// src/api.js
// 進捗バーの分母に使う概算件数を CQL で取得する

const COUNTED_TYPES = 'type in (page, blogpost, folder, whiteboard, database, embed)';

async function fetchTotalSize(domain, cql, email, apiToken) {
  const authHeader = 'Basic ' + btoa(`${email}:${apiToken}`);
  const url = `https://${domain}/wiki/rest/api/search?cql=${encodeURIComponent(cql)}&limit=0`;
  const response = await fetch(url, { headers: { 'Authorization': authHeader, 'Accept': 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const data = await response.json();
  return data.totalSize;
}

export function getTotalPageCount(domain, spaceKey, email, apiToken) {
  return fetchTotalSize(domain, `space = "${spaceKey}" AND ${COUNTED_TYPES}`, email, apiToken);
}

export function getChildPageCountForCurrentPage(domain, pageId, email, apiToken) {
  return fetchTotalSize(domain, `ancestor = "${pageId}" AND ${COUNTED_TYPES}`, email, apiToken);
}
