// src/contentTree.js
//
// Confluence のコンテンツツリーを取得する。
// - Confluence Cloud REST API v2 の direct-children を使い、page / folder / whiteboard /
//   database / embed(Smart Link) / blogpost のすべての種別をツリーに含める
// - 訪問済み ID の管理・深さ上限・件数上限・ページネーション URL の重複検知で
//   無限ループを構造的に防ぐ
// - 並列数は p-limit で制御し、429 / 5xx はリトライする

import pLimit from './lib/p-limit.js';

export const MAX_PAGES = 10000;        // 取得件数の上限
const PAGE_LIMIT = 250;                // v2 API の 1 リクエストあたり最大件数
const SEARCH_LIMIT = 100;              // v1 search API の 1 リクエストあたり件数
const MAX_DEPTH = 50;                  // ツリーの深さ上限
const MAX_PAGINATION_PAGES = 1000;     // 1 リスト取得あたりのページネーション上限
const MAX_RETRIES = 3;
const DEFAULT_CONCURRENCY = 6;
const LOW_SPEED_CONCURRENCY = 2;
const LOW_SPEED_DELAY_MS = 300;

// テストから調整できる設定
export const config = {
  retryBaseMs: 1000
};

export const CONTENT_TYPES = ['page', 'blogpost', 'folder', 'whiteboard', 'database', 'embed'];

// v2 API のパス上の複数形
const PLURAL = {
  page: 'pages',
  blogpost: 'blogposts',
  folder: 'folders',
  whiteboard: 'whiteboards',
  database: 'databases',
  embed: 'embeds'
};

// 子要素を持ちうる種別(blogpost は子を持てない)
const HAS_CHILDREN = new Set(['page', 'folder', 'whiteboard', 'database', 'embed']);

// スペース直下に置かれうる、page 以外の階層コンテンツ
const CONTAINER_TYPES = ['folder', 'whiteboard', 'database', 'embed'];

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Confluence の URL からコンテンツ ID と種別を判定する。
 * @returns {{id: string, type: string} | null}
 */
export function detectContentFromUrl(url) {
  if (!url) return null;
  const patterns = [
    [/\/pages\/(\d+)/, 'page'],
    [/\/folder\/(\d+)/, 'folder'],
    [/\/whiteboard\/(\d+)/, 'whiteboard'],
    [/\/database\/(\d+)/, 'database'],
    [/\/embed\/(\d+)/, 'embed'],
    [/\/blog\/(?:\d{4}\/\d{1,2}\/\d{1,2}\/)?(\d+)/, 'blogpost'],
    [/viewpage\.action\?pageId=(\d+)/, 'page']
  ];
  for (const [regex, type] of patterns) {
    const match = url.match(regex);
    if (match) return { id: match[1], type };
  }
  try {
    const pageIdParam = new URL(url).searchParams.get('pageId');
    if (pageIdParam) return { id: pageIdParam, type: 'page' };
  } catch (e) {
    // URL として解釈できない場合は null
  }
  return null;
}

export function buildAuthHeader(email, apiToken) {
  return 'Basic ' + btoa(`${email}:${apiToken}`);
}

// ---------------------------------------------------------------------------
// HTTP ヘルパー
// ---------------------------------------------------------------------------

async function fetchJson(url, authHeader, options = {}) {
  const { delayMs = 0 } = options;
  for (let attempt = 0; ; attempt++) {
    if (delayMs > 0) await sleep(delayMs);
    const response = await fetch(url, {
      headers: { 'Authorization': authHeader, 'Accept': 'application/json' }
    });
    if (response.ok) return response.json();

    const retryable = response.status === 429 || response.status >= 500;
    if (retryable && attempt < MAX_RETRIES) {
      const retryAfterHeader = response.headers && typeof response.headers.get === 'function'
        ? Number(response.headers.get('Retry-After'))
        : NaN;
      const waitMs = retryAfterHeader > 0 ? retryAfterHeader * 1000 : config.retryBaseMs * (2 ** attempt);
      console.warn(`Retrying (${attempt + 1}/${MAX_RETRIES}) after HTTP ${response.status}: ${url}`);
      await sleep(waitMs);
      continue;
    }
    const error = new Error(`HTTP ${response.status} for ${url}`);
    error.status = response.status;
    throw error;
  }
}

function resolveNextUrl(domain, next) {
  if (!next) return null;
  if (/^https?:\/\//.test(next)) return next;
  const prefix = next.startsWith('/wiki') ? '' : '/wiki';
  return `https://${domain}${prefix}${next}`;
}

/**
 * _links.next を辿って全件取得する。同じ URL を二度踏んだら打ち切る。
 */
async function fetchAllResults(domain, firstUrl, authHeader, options = {}) {
  const results = [];
  const seenUrls = new Set();
  let url = firstUrl;
  let pages = 0;
  while (url && pages < MAX_PAGINATION_PAGES) {
    if (seenUrls.has(url)) {
      console.warn(`Pagination loop detected, stopping: ${url}`);
      break;
    }
    seenUrls.add(url);
    pages++;
    const data = await fetchJson(url, authHeader, options);
    if (Array.isArray(data.results)) results.push(...data.results);
    url = resolveNextUrl(domain, data._links && data._links.next);
  }
  return results;
}

function normalizeNode(item, fallbackType = 'page') {
  return {
    id: String(item.id),
    title: item.title || '',
    type: item.type || fallbackType,
    children: []
  };
}

// ---------------------------------------------------------------------------
// 公開 API ヘルパー
// ---------------------------------------------------------------------------

/** スペースキーから v2 のスペース情報(id, name, homepageId)を取得する */
export async function getSpaceInfo(domain, spaceKey, authHeader) {
  const url = `https://${domain}/wiki/api/v2/spaces?keys=${encodeURIComponent(spaceKey)}&limit=1`;
  const data = await fetchJson(url, authHeader);
  const space = data.results && data.results[0];
  if (!space) throw new Error(`Space not found: ${spaceKey}`);
  return { id: String(space.id), name: space.name || spaceKey, homepageId: space.homepageId ? String(space.homepageId) : null };
}

/** コンテンツ単体のメタ情報(title, parentId, parentType)を取得する */
export async function getContentMeta(domain, type, id, authHeader) {
  const plural = PLURAL[type] || PLURAL.page;
  const data = await fetchJson(`https://${domain}/wiki/api/v2/${plural}/${id}`, authHeader);
  return {
    id: String(data.id),
    title: data.title || '',
    type: data.type || type,
    parentId: data.parentId ? String(data.parentId) : null,
    parentType: data.parentType || null,
    webui: data._links && data._links.webui ? data._links.webui : null
  };
}

/** 直下の子コンテンツ(全種別)を取得する */
export async function fetchDirectChildren(domain, type, id, authHeader, options = {}) {
  if (!HAS_CHILDREN.has(type)) return [];
  const url = `https://${domain}/wiki/api/v2/${PLURAL[type]}/${id}/direct-children?limit=${PAGE_LIMIT}`;
  const results = await fetchAllResults(domain, url, authHeader, options);
  return results.map(item => normalizeNode(item));
}

/**
 * スペース直下のコンテンツ(ルートページ、ルートの folder/whiteboard/database/embed、ブログ)を取得する。
 * 子要素は展開しない。
 */
export async function fetchSpaceRootNodes(domain, spaceKey, authHeader, options = {}) {
  const { space = null, concurrency = DEFAULT_CONCURRENCY, delayMs = 0, includeBlogposts = true } = options;
  const spaceInfo = space || await getSpaceInfo(domain, spaceKey, authHeader);
  const fetchOptions = { delayMs };

  // 1. ルートページ
  const rootPagesUrl = `https://${domain}/wiki/api/v2/spaces/${spaceInfo.id}/pages?depth=root&limit=${PAGE_LIMIT}`;
  const rootPages = (await fetchAllResults(domain, rootPagesUrl, authHeader, fetchOptions))
    .map(item => normalizeNode(item, 'page'));

  // 2. page 以外の階層コンテンツを CQL で列挙し、親を持たないものをルートとみなす
  const cql = `space = "${spaceKey}" AND type in (${CONTAINER_TYPES.join(', ')})`;
  const searchUrl = `https://${domain}/wiki/rest/api/search?cql=${encodeURIComponent(cql)}&limit=${SEARCH_LIMIT}`;
  let containers = [];
  try {
    const searchResults = await fetchAllResults(domain, searchUrl, authHeader, fetchOptions);
    containers = searchResults
      .map(result => result.content || result)
      .filter(item => item && item.id && CONTAINER_TYPES.includes(item.type))
      .map(item => normalizeNode(item));
  } catch (error) {
    console.warn(`Container search failed for space ${spaceKey}:`, error.message);
  }

  const limit = pLimit(concurrency);
  const rootContainers = (await Promise.all(
    containers.map(container => limit(async () => {
      try {
        const meta = await getContentMeta(domain, container.type, container.id, authHeader);
        if (meta.parentId) return null;
        return { ...container, title: meta.title || container.title };
      } catch (error) {
        console.warn(`Failed to resolve parent of ${container.type} ${container.id}:`, error.message);
        return null;
      }
    }))
  )).filter(Boolean);

  // 3. ブログ記事(階層を持たないので平坦に並べる)
  let blogposts = [];
  if (includeBlogposts) {
    try {
      const blogUrl = `https://${domain}/wiki/api/v2/spaces/${spaceInfo.id}/blogposts?limit=${PAGE_LIMIT}`;
      blogposts = (await fetchAllResults(domain, blogUrl, authHeader, fetchOptions))
        .map(item => normalizeNode({ ...item, type: 'blogpost' }));
    } catch (error) {
      console.warn(`Blog post listing failed for space ${spaceKey}:`, error.message);
    }
  }

  // ホームページを先頭にする
  if (spaceInfo.homepageId) {
    rootPages.sort((a, b) => (a.id === spaceInfo.homepageId ? -1 : 0) - (b.id === spaceInfo.homepageId ? -1 : 0));
  }
  rootContainers.sort((a, b) => a.title.localeCompare(b.title, 'ja'));

  return [...rootPages, ...rootContainers, ...blogposts];
}

// ---------------------------------------------------------------------------
// ツリー構築
// ---------------------------------------------------------------------------

function createContext(domain, authHeader, progressCallback, isLowSpeedMode) {
  return {
    domain,
    authHeader,
    progressCallback,
    delayMs: isLowSpeedMode ? LOW_SPEED_DELAY_MS : 0,
    limit: pLimit(isLowSpeedMode ? LOW_SPEED_CONCURRENCY : DEFAULT_CONCURRENCY),
    visited: new Set(),
    counter: { count: 0 },
    limitReached: false
  };
}

/**
 * node の配下を再帰的に取得して node.children に格納する。
 * 訪問済みの ID は二度と辿らないため、循環参照があっても停止する。
 */
async function buildSubtree(ctx, node, depth) {
  ctx.visited.add(node.id);
  node.children = [];

  if (!HAS_CHILDREN.has(node.type)) return node;
  if (depth >= MAX_DEPTH) {
    console.warn(`Max depth ${MAX_DEPTH} reached at ${node.type} ${node.id}`);
    return node;
  }
  if (ctx.counter.count >= MAX_PAGES) {
    ctx.limitReached = true;
    return node;
  }

  let children;
  try {
    children = await ctx.limit(() =>
      fetchDirectChildren(ctx.domain, node.type, node.id, ctx.authHeader, { delayMs: ctx.delayMs })
    );
  } catch (error) {
    console.warn(`Failed to fetch children of ${node.type} ${node.id}:`, error.message);
    node.error = error.message;
    return node;
  }

  const fresh = [];
  for (const child of children) {
    if (ctx.visited.has(child.id)) continue;          // 循環・重複は無視
    if (ctx.counter.count >= MAX_PAGES) {
      ctx.limitReached = true;
      break;
    }
    ctx.visited.add(child.id);                        // 予約して二重取得を防ぐ
    ctx.counter.count++;
    fresh.push(child);
  }

  if (fresh.length > 0 && ctx.progressCallback) ctx.progressCallback(fresh.length);

  node.children = await Promise.all(fresh.map(child => buildSubtree(ctx, child, depth + 1)));
  return node;
}

/**
 * コンテンツツリーを取得する。
 * @param {string} domain
 * @param {string} spaceKey
 * @param {string} email
 * @param {string} apiToken
 * @param {string|null} startPageId  起点コンテンツ ID。null ならスペース全体
 * @param {function|null} progressCallback  取得件数の増分を受け取る
 * @param {boolean} isLowSpeedMode
 * @param {string|null} startType  起点コンテンツの種別(省略時 page)
 * @returns {Promise<{spaceName: string, tree: Array, limitReached: boolean}>}
 */
export async function fetchPageTree(domain, spaceKey, email, apiToken, startPageId = null, progressCallback = null, isLowSpeedMode = false, startType = null) {
  const authHeader = buildAuthHeader(email, apiToken);
  const ctx = createContext(domain, authHeader, progressCallback, isLowSpeedMode);

  let spaceInfo = null;
  try {
    spaceInfo = await getSpaceInfo(domain, spaceKey, authHeader);
  } catch (error) {
    console.warn(`Space lookup failed for ${spaceKey}:`, error.message);
    if (!startPageId) throw error;
  }

  let tree;
  if (startPageId) {
    const type = CONTENT_TYPES.includes(startType) ? startType : 'page';
    const meta = await getContentMeta(domain, type, startPageId, authHeader);
    const root = { id: meta.id, title: meta.title, type: meta.type || type, children: [] };
    ctx.counter.count = 1;
    await buildSubtree(ctx, root, 0);
    tree = [root];
  } else {
    const roots = await fetchSpaceRootNodes(domain, spaceKey, authHeader, {
      space: spaceInfo,
      concurrency: isLowSpeedMode ? LOW_SPEED_CONCURRENCY : DEFAULT_CONCURRENCY,
      delayMs: ctx.delayMs
    });
    const accepted = [];
    for (const root of roots) {
      if (ctx.visited.has(root.id)) continue;
      if (ctx.counter.count >= MAX_PAGES) {
        ctx.limitReached = true;
        break;
      }
      ctx.visited.add(root.id);
      ctx.counter.count++;
      accepted.push(root);
    }
    if (accepted.length > 0 && progressCallback) progressCallback(accepted.length);
    tree = await Promise.all(accepted.map(root => buildSubtree(ctx, root, 0)));
  }

  return {
    spaceName: (spaceInfo && spaceInfo.name) || spaceKey,
    tree,
    limitReached: ctx.limitReached || ctx.counter.count >= MAX_PAGES
  };
}
