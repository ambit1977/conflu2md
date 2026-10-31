// test/contentTree.test.js
import { jest } from '@jest/globals';
import {
  fetchPageTree,
  fetchDirectChildren,
  fetchSpaceRootNodes,
  detectContentFromUrl,
  config
} from '../src/contentTree.js';

const DOMAIN = 'example.atlassian.net';
const BASE = `https://${DOMAIN}`;

function jsonResponse(body, status = 200, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name] ?? null },
    json: async () => body
  };
}

/**
 * URL(クエリ含む)→レスポンス定義のマップから fetch モックを作る。
 * 値が配列なら呼び出し順に返す(リトライのテスト用)。
 */
function mockFetch(routes) {
  const calls = [];
  const fetchMock = jest.fn(async (url) => {
    calls.push(url);
    const path = url.replace(BASE, '');
    let route = routes[path];
    if (route === undefined) {
      return jsonResponse({ message: `no route for ${path}` }, 404);
    }
    if (Array.isArray(route)) {
      route = route.length > 1 ? route.shift() : route[0];
    }
    return typeof route === 'function' ? route() : jsonResponse(route);
  });
  global.fetch = fetchMock;
  return { fetchMock, calls };
}

const children = (items, next = null) => ({
  results: items,
  _links: next ? { next } : {}
});

const SPACE_ROUTE = {
  '/wiki/api/v2/spaces?keys=KEY&limit=1': { results: [{ id: '100', key: 'KEY', name: 'Test Space', homepageId: '1' }] }
};

beforeEach(() => {
  config.retryBaseMs = 1;
});

describe('detectContentFromUrl', () => {
  test.each([
    ['https://x.atlassian.net/wiki/spaces/KEY/pages/123/Title', { id: '123', type: 'page' }],
    ['https://x.atlassian.net/wiki/spaces/KEY/folder/456', { id: '456', type: 'folder' }],
    ['https://x.atlassian.net/wiki/spaces/KEY/whiteboard/789', { id: '789', type: 'whiteboard' }],
    ['https://x.atlassian.net/wiki/spaces/KEY/database/321', { id: '321', type: 'database' }],
    ['https://x.atlassian.net/wiki/spaces/KEY/embed/654', { id: '654', type: 'embed' }],
    ['https://x.atlassian.net/wiki/spaces/KEY/blog/2025/01/31/987/Title', { id: '987', type: 'blogpost' }],
    ['https://x.atlassian.net/wiki/pages/viewpage.action?pageId=555', { id: '555', type: 'page' }],
    ['https://x.atlassian.net/wiki/spaces/KEY/overview', null],
    [null, null]
  ])('%s', (url, expected) => {
    expect(detectContentFromUrl(url)).toEqual(expected);
  });
});

describe('fetchDirectChildren', () => {
  test('follows _links.next pagination and keeps all content types', async () => {
    const { calls } = mockFetch({
      '/wiki/api/v2/pages/1/direct-children?limit=250': children(
        [{ id: 2, title: 'Child page', type: 'page' }, { id: 3, title: 'A folder', type: 'folder' }],
        '/wiki/api/v2/pages/1/direct-children?limit=250&cursor=abc'
      ),
      '/wiki/api/v2/pages/1/direct-children?limit=250&cursor=abc': children(
        [{ id: 4, title: 'Board', type: 'whiteboard' }, { id: 5, title: 'DB', type: 'database' }]
      )
    });

    const result = await fetchDirectChildren(DOMAIN, 'page', '1', 'Basic x');

    expect(result.map(n => [n.id, n.type])).toEqual([['2', 'page'], ['3', 'folder'], ['4', 'whiteboard'], ['5', 'database']]);
    expect(calls).toHaveLength(2);
  });

  test('stops when pagination points back to an already fetched URL', async () => {
    mockFetch({
      '/wiki/api/v2/folders/9/direct-children?limit=250': children(
        [{ id: 10, title: 'x', type: 'page' }],
        '/wiki/api/v2/folders/9/direct-children?limit=250'   // 自分自身を指す壊れた next
      )
    });

    const result = await fetchDirectChildren(DOMAIN, 'folder', '9', 'Basic x');
    expect(result).toHaveLength(1);
  });

  test('returns nothing for blog posts without calling the API', async () => {
    const { fetchMock } = mockFetch({});
    expect(await fetchDirectChildren(DOMAIN, 'blogpost', '1', 'Basic x')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('retries on 429 and succeeds', async () => {
    const { calls } = mockFetch({
      '/wiki/api/v2/pages/1/direct-children?limit=250': [
        () => jsonResponse({}, 429, { 'Retry-After': '0' }),
        () => jsonResponse(children([{ id: 2, title: 'ok', type: 'page' }]))
      ]
    });

    const result = await fetchDirectChildren(DOMAIN, 'page', '1', 'Basic x');
    expect(result).toHaveLength(1);
    expect(calls).toHaveLength(2);
  });
});

describe('fetchPageTree', () => {
  test('terminates on cyclic child references and reports each node once', async () => {
    const { calls } = mockFetch({
      ...SPACE_ROUTE,
      '/wiki/api/v2/pages/1': { id: '1', title: 'Root', type: 'page', parentId: null },
      // 1 → 2 → 1 という循環(API の不整合を想定)
      '/wiki/api/v2/pages/1/direct-children?limit=250': children([{ id: 2, title: 'Two', type: 'page' }]),
      '/wiki/api/v2/pages/2/direct-children?limit=250': children([{ id: 1, title: 'Root again', type: 'page' }, { id: 3, title: 'Three', type: 'page' }]),
      '/wiki/api/v2/pages/3/direct-children?limit=250': children([])
    });

    const progress = jest.fn();
    const result = await fetchPageTree(DOMAIN, 'KEY', 'a@b', 'tok', '1', progress, false, 'page');

    expect(result.tree).toEqual([{
      id: '1', title: 'Root', type: 'page', children: [{
        id: '2', title: 'Two', type: 'page', children: [{ id: '3', title: 'Three', type: 'page', children: [] }]
      }]
    }]);
    expect(result.limitReached).toBe(false);
    expect(progress.mock.calls.map(c => c[0])).toEqual([1, 1]);
    // 各ノードの子取得は 1 回ずつ
    const childCalls = calls.filter(u => u.includes('direct-children'));
    expect(childCalls).toHaveLength(3);
  });

  test('builds a full-space tree with root folders, nested types and blog posts', async () => {
    mockFetch({
      ...SPACE_ROUTE,
      '/wiki/api/v2/spaces/100/pages?depth=root&limit=250': { results: [{ id: 2, title: 'Orphan page' }, { id: 1, title: 'Home' }] },
      [`/wiki/rest/api/search?cql=${encodeURIComponent('space = "KEY" AND type in (folder, whiteboard, database, embed)')}&limit=100`]: {
        results: [
          { content: { id: '20', title: 'Root folder', type: 'folder' } },
          { content: { id: '30', title: 'Nested board', type: 'whiteboard' } }
        ],
        _links: {}
      },
      '/wiki/api/v2/folders/20': { id: '20', title: 'Root folder', type: 'folder', parentId: null },
      '/wiki/api/v2/whiteboards/30': { id: '30', title: 'Nested board', type: 'whiteboard', parentId: '1', parentType: 'page' },
      '/wiki/api/v2/spaces/100/blogposts?limit=250': { results: [{ id: 40, title: 'Blog' }] },
      '/wiki/api/v2/pages/1/direct-children?limit=250': children([{ id: 30, title: 'Nested board', type: 'whiteboard' }]),
      '/wiki/api/v2/pages/2/direct-children?limit=250': children([]),
      '/wiki/api/v2/whiteboards/30/direct-children?limit=250': children([]),
      '/wiki/api/v2/folders/20/direct-children?limit=250': children([{ id: 21, title: 'In folder', type: 'page' }, { id: 22, title: 'Link', type: 'embed' }]),
      '/wiki/api/v2/pages/21/direct-children?limit=250': children([]),
      '/wiki/api/v2/embeds/22/direct-children?limit=250': children([])
    });

    const result = await fetchPageTree(DOMAIN, 'KEY', 'a@b', 'tok', null, null, false);

    expect(result.spaceName).toBe('Test Space');
    // ホームページが先頭、続いてルートページ、ルートフォルダ、ブログ
    expect(result.tree.map(n => [n.id, n.type])).toEqual([['1', 'page'], ['2', 'page'], ['20', 'folder'], ['40', 'blogpost']]);
    expect(result.tree[0].children).toEqual([{ id: '30', title: 'Nested board', type: 'whiteboard', children: [] }]);
    expect(result.tree[2].children.map(n => [n.id, n.type])).toEqual([['21', 'page'], ['22', 'embed']]);
  });

  test('keeps the tree when one subtree fails to load', async () => {
    mockFetch({
      ...SPACE_ROUTE,
      '/wiki/api/v2/pages/1': { id: '1', title: 'Root', type: 'page' },
      '/wiki/api/v2/pages/1/direct-children?limit=250': children([{ id: 2, title: 'Broken', type: 'page' }, { id: 3, title: 'Fine', type: 'page' }]),
      '/wiki/api/v2/pages/2/direct-children?limit=250': () => jsonResponse({}, 403),
      '/wiki/api/v2/pages/3/direct-children?limit=250': children([])
    });

    const result = await fetchPageTree(DOMAIN, 'KEY', 'a@b', 'tok', '1', null, false, 'page');
    const [broken, fine] = result.tree[0].children;
    expect(broken.children).toEqual([]);
    expect(broken.error).toMatch(/403/);
    expect(fine.id).toBe('3');
  });
});

describe('fetchSpaceRootNodes', () => {
  test('still returns root pages when the container search fails', async () => {
    mockFetch({
      ...SPACE_ROUTE,
      '/wiki/api/v2/spaces/100/pages?depth=root&limit=250': { results: [{ id: 1, title: 'Home' }] }
      // search と blogposts は 404 → 無視される
    });

    const roots = await fetchSpaceRootNodes(DOMAIN, 'KEY', 'Basic x');
    expect(roots).toEqual([{ id: '1', title: 'Home', type: 'page', children: [] }]);
  });
});
