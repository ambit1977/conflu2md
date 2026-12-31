// background.js
import { blobToDataURL } from './src/utils.js';
import { simpleHtmlToMarkdown } from './src/markdownConverter.js';
import { updateMentionsInMarkdown } from './src/mentionResolver.js'; // 利用している場合
import { runAllDatabaseTests } from './src/api_test.js'; // Add static import

console.log("Starting background.js with combined pages Markdown generation.");

// 本文を持たない(REST API で本文を取得できない)コンテンツ種別
const STUB_TYPES = new Set(['folder', 'whiteboard', 'embed']);
const V2_PLURAL = { page: 'pages', blogpost: 'blogposts', folder: 'folders', whiteboard: 'whiteboards', database: 'databases', embed: 'embeds' };

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * folder / whiteboard / embed(Smart Link) のように本文を取得できない種別について、
 * メタ情報と Confluence 上の URL だけを記した Markdown を生成する。
 */
async function buildStubEntry(domain, authHeader, contentId, type) {
  try {
    const url = `https://${domain}/wiki/api/v2/${V2_PLURAL[type]}/${contentId}`;
    const response = await fetch(url, { headers: { 'Authorization': authHeader, 'Accept': 'application/json' } });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    const data = await response.json();

    const title = data.title || `${type} ${contentId}`;
    const webui = data._links && data._links.webui ? data._links.webui : '';
    const contentUrl = webui ? (/^https?:\/\//.test(webui) ? webui : `https://${domain}/wiki${webui}`) : '';
    const exportDate = new Date().toISOString();

    let markdown = `# ${title}\n\n*Type: ${type}*\n`;
    if (data.createdAt) markdown += `*Created: ${data.createdAt}*\n`;
    if (contentUrl) markdown += `*URL: ${contentUrl}*\n`;
    markdown += `*Exported: ${exportDate}*\n\n---\n\n`;

    const notes = {
      folder: 'This is a folder. It has no body content; its child contents are exported as separate sections.',
      whiteboard: 'Whiteboard content cannot be exported through the Confluence REST API. Open it in Confluence to view it.',
      embed: 'This is a Smart Link (embed) in the content tree. Open it in Confluence to view the linked content.'
    };
    markdown += (notes[type] || '') + (contentUrl ? `\n\n[Open in Confluence](${contentUrl})` : '');

    const html = `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="UTF-8">\n<title>${escapeHtml(title)}</title>\n</head>\n<body>\n<h1>${escapeHtml(title)}</h1>\n<p>Content ID: ${contentId}</p>\n<p>Content Type: ${type}</p>\n<p>URL: ${escapeHtml(contentUrl)}</p>\n<p>Exported: ${exportDate}</p>\n</body>\n</html>`;

    return {
      markdown: markdown + "\n\n",
      html,
      rawData: { pageId: contentId, type, title, url: contentUrl, exportDate, originalData: data }
    };
  } catch (error) {
    console.warn(`Failed to fetch ${type} ${contentId}:`, error);
    return { markdown: '', html: '', rawData: { pageId: contentId, type, error: error.toString() } };
  }
}

// ADF parsing function for database content
function parseADFForDatabaseContent(content) {
  console.log("Debug: Starting ADF parsing for database content");
  console.log("Debug: ADF content structure:", JSON.stringify(content, null, 2));
  const extractedData = [];
  
  function traverseADFNode(node, depth = 0) {
    if (!node) return;
    
    const indent = "  ".repeat(depth);
    console.log(`${indent}Debug: Examining ADF node type: ${node.type}`, node);
    
    // Look for extension nodes which may contain database data
    if (node.type === 'extension' || node.type === 'bodiedExtension') {
      console.log(`${indent}Debug: Found extension node:`, node);
      
      // Check if this extension contains database-like data
      if (node.attrs && (
        node.attrs.extensionKey === 'database' ||
        node.attrs.localId || 
        (node.attrs.parameters && Object.keys(node.attrs.parameters).length > 0)
      )) {
        console.log(`${indent}Debug: Extension appears to be database-related:`, node.attrs);
        
        // Try to extract data from various parts of the extension
        if (node.content && Array.isArray(node.content)) {
          console.log(`${indent}Debug: Extension has content array with ${node.content.length} items`);
          node.content.forEach((item, index) => {
            console.log(`${indent}Debug: Extension content item ${index}:`, item);
            traverseADFNode(item, depth + 1);
          });
        }
        
        // Check for parameters that might contain data
        if (node.attrs.parameters) {
          console.log(`${indent}Debug: Extension parameters:`, node.attrs.parameters);
          Object.entries(node.attrs.parameters).forEach(([key, value]) => {
            if (typeof value === 'object') {
              extractedData.push({ parameter: key, data: JSON.stringify(value) });
            } else {
              extractedData.push({ parameter: key, data: value });
            }
          });
        }
      }
    }
    
    // Look for table nodes (might be how database content is structured)
    if (node.type === 'table') {
      console.log(`${indent}Debug: Found table node:`, node);
      
      if (node.content && Array.isArray(node.content)) {
        const tableData = [];
        
        node.content.forEach((row, rowIndex) => {
          if (row.type === 'tableRow' && row.content) {
            const rowData = {};
            
            row.content.forEach((cell, cellIndex) => {
              if ((cell.type === 'tableCell' || cell.type === 'tableHeader') && cell.content) {
                const cellText = extractTextFromADFNode(cell);
                rowData[`column_${cellIndex}`] = cellText;
              }
            });
            
            if (Object.keys(rowData).length > 0) {
              tableData.push(rowData);
            }
          }
        });
        
        if (tableData.length > 0) {
          console.log(`${indent}Debug: Extracted table data:`, tableData);
          extractedData.push(...tableData);
        }
      }
    }
    
    // Recursively traverse child nodes
    if (node.content && Array.isArray(node.content)) {
      node.content.forEach(child => traverseADFNode(child, depth + 1));
    }
  }
  
  // Extract text content from ADF nodes
  function extractTextFromADFNode(node) {
    if (!node) return '';
    
    if (node.type === 'text') {
      return node.text || '';
    }
    
    if (node.content && Array.isArray(node.content)) {
      return node.content.map(child => extractTextFromADFNode(child)).join('');
    }
    
    return '';
  }
  
  // Start traversal
  if (Array.isArray(content)) {
    console.log(`Debug: Starting traversal of ${content.length} top-level nodes`);
    content.forEach((node, index) => {
      console.log(`Debug: Processing top-level node ${index}:`, node);
      traverseADFNode(node, 0);
    });
  } else {
    console.log(`Debug: Starting traversal of single node:`, content);
    traverseADFNode(content, 0);
  }
  
  console.log(`Debug: ADF parsing completed. Extracted ${extractedData.length} items:`, extractedData);
  return extractedData;
}

let globalPagesMarkdown = [];  // Promise.all の結果を格納するグローバル変数
let globalPagesHtml = [];      // HTMLデータを格納するグローバル変数
let globalPagesRawData = [];   // 生データ（JSON）を格納するグローバル変数

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  console.log("Message received in background:", request);
  
  // Handle Database API Test requests
  if (request.action === 'testDatabaseAPI') {
    console.log("Received database API test request:", request);
    
    const { domain, email, apiToken, pageId } = request;
    
    // Execute API tests directly
    runAllDatabaseTests(domain, email, apiToken, pageId)
      .then(results => {
        console.log("Database API test results:", results);
        sendResponse({ success: true, results: results });
      })
      .catch(error => {
        console.error("Database API test error:", error);
        sendResponse({ success: false, error: error.message });
      });
    
    return true; // Keep message channel open for async response
  }
  
  // Handle regular page download requests
  const { email, apiToken, pageIds } = request;
  const domain = request.domain;
  const pageTypes = request.pageTypes || {};   // { contentId: 'page' | 'folder' | ... } 省略時は page 扱い
  
  // 必要な情報の検証
  if (!domain || !email || !apiToken || !pageIds || pageIds.length === 0) {
    console.error("Missing required information:", { domain, email: !!email, apiToken: !!apiToken, pageIds });
    sendResponse({ message: 'Missing required information' });
    return true;
  }
  
  const authHeader = 'Basic ' + btoa(`${email}:${apiToken}`);
  console.log("Using domain:", domain);
  console.log("Email:", email);
  console.log("Page IDs:", pageIds);

  // グローバルに Promise.all の結果を保持する変数
  let globalPagesMarkdown = [];

  let markdownPromises = pageIds.map((pageId) => {
    // folder / whiteboard / embed は本文を持たないので v2 API のメタ情報だけで出力する
    const knownType = pageTypes[pageId];
    if (knownType && STUB_TYPES.has(knownType)) {
      return buildStubEntry(domain, authHeader, pageId, knownType);
    }

    const url = `https://${domain}/wiki/rest/api/content/${pageId}?expand=body.storage,version,history,_links`;
    console.log("Fetching URL for page ID", pageId, ":", url);
    return fetch(url, {
      headers: {
        'Authorization': authHeader,
        'Content-Type': 'application/json'
      }
    })
      .then(response => {
        console.log("Response received for page ID:", pageId, response);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} when fetching content ${pageId}`);
        }
        return response.json();
      })
      .then(async data => {
        console.log("Data received for page ID:", pageId, data);
        const htmlContent = data.body && data.body.storage && data.body.storage.value;
        const pageType = data.type || "page";
        
        console.log(`Debug: Processing page ${pageId}, Type: ${pageType}, Title: "${data.title}"`);
        
        // デバッグ用の生データ格納オブジェクトを初期化
        let rawDataDebug = {
          originalData: data,
          originalApiResponse: {},
          adfContent: null,
          explorationResults: []
        };
        
        let processedContent = htmlContent || '';

        // Check if this is a database page and try to fetch additional content
        if (pageType === "database" || !htmlContent || htmlContent.trim().length < 100) {
          console.log(`Debug: Attempting to fetch database content for pageId ${pageId}`);
          
          try {
            // Database探索：Confluenceデータベース専用APIの探索
            const explorationApis = [
              // 標準的なConfluence API v1エンドポイント
              `https://${domain}/wiki/rest/api/content/${pageId}?expand=body.export_view,body.styled_view,body.view,children.page`,
              // Internal database API endpoints (推測)
              `https://${domain}/wiki/rest/databases/1.0/database/${pageId}`,
              `https://${domain}/wiki/rest/databases/1.0/database/${pageId}/items`,
              `https://${domain}/wiki/rest/databases/1.0/database/${pageId}/schema`,
              // Smart Links / Entity API
              `https://${domain}/wiki/rest/entity-service/1.0/entity/${pageId}`,
              // Page tree API for database content
              `https://${domain}/wiki/rest/pagetree/1.0/pagetree/${pageId}`,
              // Analytics API (might contain database data)
              `https://${domain}/wiki/rest/analytics/1.0/content/${pageId}`,
              // Content property with database-specific keys
              `https://${domain}/wiki/rest/api/content/${pageId}/property/database-schema`,
              `https://${domain}/wiki/rest/api/content/${pageId}/property/database-data`,
              // Confluence内部API（推測）
              `https://${domain}/wiki/rest/tinymce/1/content/${pageId}`,
              `https://${domain}/wiki/rest/ui/1.0/content/${pageId}`,
              // 直接的なデータベースクエリ（推測）
              `https://${domain}/gateway/api/confluence-database/v1/databases/${pageId}`,
              `https://${domain}/gateway/api/confluence-database/v1/databases/${pageId}/records`,
            ];
            
            // APIエンドポイントを順次試す
            for (const apiUrl of explorationApis) {
              console.log(`Debug: Exploring API: ${apiUrl}`);
              
              try {
                const response = await fetch(apiUrl, {
                  headers: { 'Authorization': authHeader, 'Content-Type': 'application/json' }
                });
                
                console.log(`Debug: API ${apiUrl} returned status: ${response.status} ${response.statusText}`);
                
                if (response.ok) {
                  const responseData = await response.json();
                  console.log(`Debug: API ${apiUrl} returned data:`, responseData);
                  
                  // レスポンスを生データに保存
                  const apiKey = apiUrl.split('/').slice(-2).join('_').replace(/[?&=]/g, '_');
                  rawDataDebug.originalApiResponse[`exploration_${apiKey}`] = responseData;
                  
                  // データベース特有の処理
                  if (apiUrl.includes('/database/records') && responseData.records) {
                    console.log(`Debug: Found database records: ${responseData.records.length} items`);
                    // レコードデータをHTMLテーブルに変換
                    if (responseData.records.length > 0) {
                      let tableContent = "<div>\n<h2>Database Records</h2>\n";
                      tableContent += "<table border='1' data-type='database-table'>\n<thead>\n<tr>\n";
                      
                      const firstRecord = responseData.records[0];
                      const columns = Object.keys(firstRecord).filter(key => !key.startsWith('_'));
                      
                      columns.forEach(col => {
                        tableContent += `<th>${col}</th>\n`;
                      });
                      
                      tableContent += "</tr>\n</thead>\n<tbody>\n";
                      
                      responseData.records.forEach(record => {
                        tableContent += "<tr>\n";
                        columns.forEach(col => {
                          let value = record[col];
                          if (typeof value === 'object' && value !== null) {
                            value = JSON.stringify(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                          } else if (value === undefined || value === null) {
                            value = '';
                          }
                          tableContent += `<td>${value}</td>\n`;
                        });
                        tableContent += "</tr>\n";
                      });
                      
                      tableContent += "</tbody>\n</table>\n</div>";
                      
                      if (processedContent && processedContent.length > 100) {
                        processedContent += "\n\n" + tableContent;
                      } else {
                        processedContent = tableContent;
                      }
                      foundContent = true;
                    }
                  }
                  
                  // 検索API結果の処理
                  if (apiUrl.includes('/search') && responseData.results) {
                    console.log(`Debug: Found search results: ${responseData.results.length} items`);
                    let searchContent = "<div>\n<h2>Child Pages from Search</h2>\n<ul>\n";
                    
                    responseData.results.forEach(result => {
                      const title = result.content?.title || result.title || 'Untitled';
                      const url = result.content?._links?.webui ? `https://${domain}/wiki${result.content._links.webui}` : '';
                      searchContent += `<li><a href="${url}">${title}</a></li>\n`;
                    });
                    
                    searchContent += "</ul>\n</div>";
                    processedContent += "\n\n" + searchContent;
                  }
                  
                  // Children pages processing
                  if (responseData.results && Array.isArray(responseData.results)) {
                    console.log(`Debug: Found child pages: ${responseData.results.length} items`);
                    let childContent = "\n\n## Database Items\n\n";
                    
                    for (const child of responseData.results) {
                      const childUrl = child._links && child._links.webui ? 
                        `https://${domain}/wiki${child._links.webui}` : "";
                      childContent += `- [${child.title}](${childUrl})\n`;
                    }
                    
                    processedContent += childContent;
                  }
                  
                } else {
                  // エラーレスポンスも記録
                  try {
                    const errorText = await response.text();
                    console.log(`Debug: API ${apiUrl} error response:`, errorText);
                    rawDataDebug.originalApiResponse[`error_${apiUrl.split('/').slice(-1)[0]}`] = {
                      status: response.status,
                      statusText: response.statusText,
                      errorText: errorText
                    };
                  } catch (e) {
                    console.log(`Debug: Could not read error response for ${apiUrl}`);
                  }
                }
              } catch (apiError) {
                console.warn(`Debug: Error calling API ${apiUrl}:`, apiError);
                rawDataDebug.originalApiResponse[`error_${apiUrl.split('/').slice(-1)[0]}`] = {
                  error: apiError.toString()
                };
              }
            }
          } catch (dbError) {
            console.warn(`Debug: Database content fetch failed for ${pageId}:`, dbError);
          }
        }
        
        // ADF-based content parsing for database pages
        if (pageType === "database") {
          console.log(`Debug: Starting comprehensive database content extraction for page ${pageId}`);
          
          // Strategy 1: Try to get content from current tab's DOM
          try {
            console.log(`Debug: Attempting to extract database content from current tab DOM`);
            
            // Get current tab and inject content script to extract table data
            const tabs = await chrome.tabs.query({active: true, currentWindow: true});
            if (tabs.length > 0) {
              const tabId = tabs[0].id;
              
              // Inject script to extract database table content
              const results = await chrome.scripting.executeScript({
                target: { tabId: tabId },
                func: () => {
                  // Look for database table elements
                  const tableSelectors = [
                    'table[data-testid="database-table"]',
                    'table.database-table',
                    '[data-testid="database-table"]',
                    '.confluence-table',
                    'table:not(.metadata-table)',
                    '.ak-renderer-table-number-column-wrapper table',
                    '[role="table"]',
                    '.database-view table'
                  ];
                  
                  let extractedTableData = null;
                  
                  for (const selector of tableSelectors) {
                    const tables = document.querySelectorAll(selector);
                    console.log(`Checking selector ${selector}, found ${tables.length} tables`);
                    
                    for (const table of tables) {
                      if (table.rows && table.rows.length > 0) {
                        const tableData = {
                          selector: selector,
                          rows: [],
                          headers: []
                        };
                        
                        // Extract headers
                        const headerRow = table.querySelector('thead tr, tr:first-child');
                        if (headerRow) {
                          const headers = Array.from(headerRow.cells || headerRow.querySelectorAll('th, td'));
                          tableData.headers = headers.map(cell => cell.textContent.trim());
                        }
                        
                        // Extract data rows
                        const dataRows = table.querySelectorAll('tbody tr, tr:not(:first-child)');
                        for (const row of dataRows) {
                          const cells = Array.from(row.cells || row.querySelectorAll('td, th'));
                          const rowData = cells.map(cell => cell.textContent.trim());
                          if (rowData.some(cell => cell.length > 0)) {
                            tableData.rows.push(rowData);
                          }
                        }
                        
                        if (tableData.rows.length > 0) {
                          extractedTableData = tableData;
                          break;
                        }
                      }
                    }
                    
                    if (extractedTableData) break;
                  }
                  
                  return {
                    success: extractedTableData !== null,
                    data: extractedTableData,
                    pageTitle: document.title,
                    url: window.location.href,
                    allTables: document.querySelectorAll('table').length,
                    bodyText: document.body.innerText.substring(0, 1000)
                  };
                }
              });
              
              if (results && results[0] && results[0].result) {
                const domResult = results[0].result;
                console.log(`Debug: DOM extraction result:`, domResult);
                
                rawDataDebug.domExtraction = domResult;
                
                if (domResult.success && domResult.data) {
                  console.log(`Debug: Successfully extracted table data from DOM`);
                  
                  // Convert DOM table data to HTML
                  const tableData = domResult.data;
                  let tableHtml = `<div>\n<h2>Database Content (from DOM)</h2>\n`;
                  tableHtml += `<table border='1' data-source='dom-extraction'>\n`;
                  
                  // Add headers
                  if (tableData.headers.length > 0) {
                    tableHtml += `<thead>\n<tr>\n`;
                    tableData.headers.forEach(header => {
                      tableHtml += `<th>${header}</th>\n`;
                    });
                    tableHtml += `</tr>\n</thead>\n`;
                  }
                  
                  // Add data rows
                  tableHtml += `<tbody>\n`;
                  tableData.rows.forEach(row => {
                    tableHtml += `<tr>\n`;
                    row.forEach(cell => {
                      tableHtml += `<td>${cell}</td>\n`;
                    });
                    tableHtml += `</tr>\n`;
                  });
                  tableHtml += `</tbody>\n</table>\n</div>\n`;
                  
                  // Update processed content
                  if (processedContent && processedContent.length > 50) {
                    processedContent += "\n\n" + tableHtml;
                  } else {
                    processedContent = tableHtml;
                  }
                  
                  foundContent = true;
                  console.log(`Debug: Added DOM-extracted table to content`);
                }
              }
            }
          } catch (domError) {
            console.warn(`Debug: DOM extraction failed:`, domError);
            rawDataDebug.domExtractionError = domError.toString();
          }
          
          // Strategy 2: Continue with API exploration as fallback
          // First, try to get ADF content using v2 API with correct format
          try {
            const adfUrl = `https://${domain}/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`;
            console.log(`Debug: Fetching ADF content: ${adfUrl}`);
            
            const adfResponse = await fetch(adfUrl, {
              headers: { 'Authorization': authHeader, 'Content-Type': 'application/json' }
            });
            
            console.log(`Debug: ADF API returned status: ${adfResponse.status} ${adfResponse.statusText}`);
            
            if (adfResponse.ok) {
              const adfData = await adfResponse.json();
              console.log(`Debug: ADF data received:`, adfData);
              console.log(`Debug: ADF body structure:`, JSON.stringify(adfData.body, null, 2));
              
              // Store ADF data in raw debug info
              rawDataDebug.originalApiResponse.v2_adf_full = adfData;
              rawDataDebug.adfContent = adfData;
              
              // Parse ADF content to extract database data
              if (adfData.body && adfData.body.content) {
                console.log(`Debug: Parsing ADF content structure`);
                const extractedData = parseADFForDatabaseContent(adfData.body.content);
                
                if (extractedData && extractedData.length > 0) {
                  console.log(`Debug: Successfully extracted ${extractedData.length} database items from ADF`);
                  
                  // Convert extracted data to HTML table
                  let adfTableContent = `<div>\n<h2>Database Content (from ADF)</h2>\n`;
                  adfTableContent += `<table border='1' data-type='adf-database-table'>\n`;
                  
                  // Create header row if we have data
                  if (extractedData[0] && typeof extractedData[0] === 'object') {
                    const headers = Object.keys(extractedData[0]);
                    adfTableContent += `<thead>\n<tr>\n`;
                    headers.forEach(header => {
                      adfTableContent += `<th>${header}</th>\n`;
                    });
                    adfTableContent += `</tr>\n</thead>\n`;
                    
                    // Create data rows
                    adfTableContent += `<tbody>\n`;
                    extractedData.forEach(row => {
                      adfTableContent += `<tr>\n`;
                      headers.forEach(header => {
                        const value = row[header] || '';
                        adfTableContent += `<td>${value}</td>\n`;
                      });
                      adfTableContent += `</tr>\n`;
                    });
                    adfTableContent += `</tbody>\n`;
                  } else {
                    // Fallback for non-object data
                    adfTableContent += `<tbody>\n`;
                    extractedData.forEach(item => {
                      adfTableContent += `<tr><td>${item}</td></tr>\n`;
                    });
                    adfTableContent += `</tbody>\n`;
                  }
                  
                  adfTableContent += `</table>\n</div>\n`;
                  
                  // Add to processed content
                  if (processedContent && processedContent.length > 50) {
                    processedContent += "\n\n" + adfTableContent;
                  } else {
                    processedContent = adfTableContent;
                  }
                  
                  foundContent = true;
                  
                  // Also add raw ADF content as JSON for debugging
                  let rawAdfContent = `<div>\n<h2>Raw ADF Content (JSON)</h2>\n`;
                  rawAdfContent += `<pre style="background-color: #f5f5f5; padding: 10px; border-radius: 5px; overflow-x: auto; white-space: pre-wrap;">\n`;
                  rawAdfContent += JSON.stringify(adfData.body.content, null, 2);
                  rawAdfContent += `\n</pre>\n</div>\n`;
                  
                  processedContent += "\n\n" + rawAdfContent;
                } else {
                  console.log(`Debug: No database content found in ADF structure`);
                  
                  // Even if no structured data found, show the raw ADF for debugging
                  let rawAdfContent = `<div>\n<h2>Raw ADF Content (No Database Data Found)</h2>\n`;
                  rawAdfContent += `<pre style="background-color: #ffe6e6; padding: 10px; border-radius: 5px; overflow-x: auto; white-space: pre-wrap;">\n`;
                  rawAdfContent += JSON.stringify(adfData.body.content, null, 2);
                  rawAdfContent += `\n</pre>\n</div>\n`;
                  
                  if (processedContent && processedContent.length > 50) {
                    processedContent += "\n\n" + rawAdfContent;
                  } else {
                    processedContent = rawAdfContent;
                  }
                  
                  foundContent = true;
                }
              }
            } else {
              console.log(`Debug: ADF API returned status: ${adfResponse.status} ${adfResponse.statusText}`);
              const errorText = await adfResponse.text();
              rawDataDebug.originalApiResponse.v2_adf_error = {
                status: adfResponse.status,
                statusText: adfResponse.statusText,
                error: errorText
              };
            }
          } catch (adfError) {
            console.warn(`Debug: Error fetching ADF content: ${adfError}`);
            rawDataDebug.originalApiResponse.v2_adf_error = adfError.toString();
          }
        }
        
        if (!processedContent) {
          console.warn(`No HTML content found for page ${pageId}, but continuing with ADF parsing...`);
          processedContent = ""; // 空でも処理を続行
        }
        
        const title = data.title || "Untitled";
        const createdDate = data.history && data.history.createdDate ? data.history.createdDate : "";
        const updatedDate = data.version && data.version.when ? data.version.when : "";
        const createdBy = data.history && data.history.createdBy && data.history.createdBy.displayName ? data.history.createdBy.displayName : "";
        const updatedBy = data.version && data.version.by && data.version.by.displayName ? data.version.by.displayName : "";
        // ページURLは出力用に /wiki を必ず付与する
        const pageUrl = data._links && data._links.webui ? `https://${domain}/wiki${data._links.webui}` : "";
        
        // Add export timestamp
        const exportDate = new Date().toISOString();

        // 生データに追加の情報を設定（既に初期化済み）
        rawDataDebug.pageId = pageId;
        rawDataDebug.title = title;
        rawDataDebug.type = pageType;
        rawDataDebug.createdDate = createdDate;
        rawDataDebug.updatedDate = updatedDate;
        rawDataDebug.createdBy = createdBy;
        rawDataDebug.updatedBy = updatedBy;
        rawDataDebug.url = pageUrl;
        rawDataDebug.exportDate = exportDate;
        if (!rawDataDebug.originalApiResponse) {
          rawDataDebug.originalApiResponse = {};
        }
        rawDataDebug.originalApiResponse.v1_storage = data;
        rawDataDebug.processedHtmlContent = processedContent ? processedContent.substring(0, 5000) + (processedContent.length > 5000 ? '...[truncated]' : '') : null;

        let metaMarkdown = `# ${title}\n\n`;
        if (createdDate) {
          metaMarkdown += `*Created: ${createdDate} by ${createdBy}*\n`;
        }
        if (updatedDate) {
          metaMarkdown += `*Last Updated: ${updatedDate} by ${updatedBy}*\n`;
        }
        if (pageUrl) {
          metaMarkdown += `*URL: ${pageUrl}*\n`;
        }
        
        metaMarkdown += `*Exported: ${exportDate}*\n`;
        
        metaMarkdown += `\n---\n\n`;

        console.log("HTML content fetched for page ID:", pageId);
        console.log("=== RAW HTML CONTENT DEBUG ===");
        console.log("Full HTML length:", processedContent.length);
        
        // Look for table content specifically
        const tableMatches = processedContent.match(/<table[^>]*>[\s\S]*?<\/table>/gi);
        if (tableMatches) {
          console.log("Found", tableMatches.length, "tables in HTML:");
          tableMatches.forEach((table, index) => {
            console.log(`Table ${index + 1}:`, table.substring(0, 500) + '...');
          });
        } else {
          console.log("No tables found in HTML content");
        }
        
        // Show a sample of the HTML content
        console.log("HTML content sample (first 1000 chars):", processedContent.substring(0, 1000));
        console.log("=== END HTML DEBUG ===");

        let markdownContent;
        console.log("Debug: Final HTML content before markdown conversion (sample):", 
          processedContent.substring(0, 500) + "...[snipped]..." + processedContent.substring(processedContent.length - 500));
        
        // データベーステーブル関連のHTMLが含まれているか確認
        const hasDbRecords = processedContent.includes('class="database-records"');
        const hasDbSchema = processedContent.includes('class="database-schema"');
        console.log(`Debug: HTML contains database records: ${hasDbRecords}, database schema: ${hasDbSchema}`);
        
        try {
          markdownContent = simpleHtmlToMarkdown(processedContent, domain);
          // ※もしupdateMentionsInMarkdownを利用するならこちらも呼び出す（await updateMentionsInMarkdown(...)）
          
          // マークダウン変換後にデータベース関連セクションが含まれているか確認
          const mdHasDbRecords = markdownContent.includes('Database Records');
          const mdHasDbSchema = markdownContent.includes('Database Schema');
          console.log(`Debug: Markdown contains database records: ${mdHasDbRecords}, database schema: ${mdHasDbSchema}`);
        } catch (e) {
          console.warn(chrome.i18n.getMessage("msg_conversion_error", [pageId, e.toString()]));
          return { markdown: '', html: '', rawData: { pageId, error: e.toString() } };
        }

        // Return both markdown and HTML
        return {
          markdown: metaMarkdown + markdownContent + "\n\n",
          html: `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="UTF-8">\n<title>${title}</title>\n</head>\n<body>\n<h1>Debug HTML for: ${title}</h1>\n<p>Page ID: ${pageId}</p>\n<p>Page Type: ${pageType}</p>\n<p>Created: ${createdDate} by ${createdBy}</p>\n<p>Updated: ${updatedDate} by ${updatedBy}</p>\n<p>URL: ${pageUrl}</p>\n<p>Exported: ${exportDate}</p>\n<hr>\n${processedContent}\n</body>\n</html>`,
          rawData: rawDataDebug
        };
      })
      .catch(error => {
        console.warn(chrome.i18n.getMessage("msg_fetch_error", [pageId, error.toString()]));
        return { markdown: '', html: '', rawData: { pageId, error: error.toString() } };
      });
  });

  Promise.all(markdownPromises)
    .then((pagesData) => {
      // Extract markdown, HTML, and raw data separately
      globalPagesMarkdown = pagesData.map(data => data.markdown);
      globalPagesHtml = pagesData.map(data => data.html);
      globalPagesRawData = pagesData.map(data => data.rawData);
      
      const combinedMarkdown = globalPagesMarkdown.join("\n\n");
      const combinedHtml = globalPagesHtml.join("\n\n");
      const combinedRawData = JSON.stringify(globalPagesRawData, null, 2);
      
      console.log("Combined Markdown generated.");
      console.log("Combined HTML generated.");
      console.log("Combined Raw Data generated.");
      
      return { markdown: combinedMarkdown, html: combinedHtml, rawData: combinedRawData };
    })
    .then((data) => {
      // Create Markdown, HTML, and Raw Data blobs
      const markdownBlob = new Blob([data.markdown], { type: 'text/markdown' });
      const htmlBlob = new Blob([data.html], { type: 'text/html' });
      const rawDataBlob = new Blob([data.rawData], { type: 'application/json' });
      
      return Promise.all([
        blobToDataURL(markdownBlob),
        blobToDataURL(htmlBlob),
        blobToDataURL(rawDataBlob)
      ]);
    })
    .then((downloadUrls) => {
      const [markdownUrl, htmlUrl, rawDataUrl] = downloadUrls;
      console.log("Download URLs generated");
      
      // ファイル名の優先順位:
      //   1. popup が指定した fileName(チェックされた最上位ページのタイトル)
      //   2. 単体保存なら先頭 Markdown の見出し
      //   3. スペース名
      let baseFileName = "";
      if (request.fileName) {
        baseFileName = String(request.fileName).replace(/\.md$/i, '');
      } else if (pageIds.length === 1) {
        const firstMarkdown = globalPagesMarkdown[0] || "";
        let title = "page";
        const match = firstMarkdown.match(/^#\s*(.+)$/m);
        if (match && match[1]) {
          title = match[1].trim();
        }
        baseFileName = title;
      } else {
        baseFileName = request.spaceName || "combined_pages";
      }
      // chrome.downloads が拒否する文字を置き換える
      baseFileName = baseFileName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || "download";
      
      const markdownFileName = `${baseFileName}.md`;
      const htmlFileName = `${baseFileName}_debug.html`;
      const rawDataFileName = `${baseFileName}_rawdata.json`;
      
      console.log("Download filenames:", markdownFileName, htmlFileName, rawDataFileName);
      
      // Download Markdown file
      chrome.downloads.download({
        url: markdownUrl,
        filename: markdownFileName,
        conflictAction: 'uniquify'
      }, (downloadId) => {
        console.log("Markdown download initiated. Download ID:", downloadId);
        if (chrome.runtime.lastError) {
          console.error("Markdown download error:", chrome.runtime.lastError);
        }
      });
      
      // Download HTML file
      chrome.downloads.download({
        url: htmlUrl,
        filename: htmlFileName,
        conflictAction: 'uniquify'
      }, (downloadId) => {
        console.log("HTML download initiated. Download ID:", downloadId);
        if (chrome.runtime.lastError) {
          console.error("HTML download error:", chrome.runtime.lastError);
        }
      });
      
      // Download Raw Data file
      chrome.downloads.download({
        url: rawDataUrl,
        filename: rawDataFileName,
        conflictAction: 'uniquify'
      }, (downloadId) => {
        console.log("Raw Data download initiated. Download ID:", downloadId);
        if (chrome.runtime.lastError) {
          console.error("Raw Data download error:", chrome.runtime.lastError);
        }
      });
    })
    .catch(error => {
      console.error("Error in background processing:", error);
      console.warn(chrome.i18n.getMessage("msg_combined_error", [error.toString()]));
    });

  console.log("Sending response: Processing started");
  sendResponse({ message: 'Processing started' });
  return true;
});
