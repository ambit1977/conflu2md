// popup.js
import { updateI18nText } from './src/i18nHelper.js';
import { fetchTabInfo } from './src/tabInfo.js';
import { loadAuthInfo, saveAuthInfo, updateAuthButtonStyle } from './src/authManager.js';
import { fetchPageTree, MAX_PAGES, detectContentFromUrl } from './src/contentTree.js';
import { renderPageTree } from './src/renderTree.js';
import { showProgress, hideProgress, progressIncrement } from './src/progressManager.js';
import { getTotalPageCount, getChildPageCountForCurrentPage } from './src/api.js';
import { loadSiblingPages, hideSiblingList, addSiblingMasterCheckbox } from './src/siblingLoader.js';

let totalPageCount = 0; // 総件数を保持
// 現在のページ（「今見ているページ配下」）のタイトルを保持するグローバル変数
window.downloadRootTitle = "";

document.addEventListener('DOMContentLoaded', () => {
  updateI18nText();
  document.title = chrome.i18n.getMessage("appName");
  document.querySelector('h2').textContent = chrome.i18n.getMessage("appName");

  // バージョン番号を表示
  const manifest = chrome.runtime.getManifest();
  document.getElementById('versionDisplay').textContent = `Version: ${manifest.version}`;

  fetchTabInfo(info => {
    if (info.domain) {
      window.detectedDomain = info.domain;
      window.detectedSpaceKey = info.spaceKey;
      window.currentPageUrl = info.currentPageUrl;
      document.getElementById('domainDisplay').textContent =
        chrome.i18n.getMessage("domainLabel") + ": " + info.domain;
      document.getElementById('spaceKeyDisplay').textContent =
        chrome.i18n.getMessage("spaceKeyLabel") + ": " + info.spaceKey;
    } else {
      document.getElementById('domainDisplay').textContent =
        chrome.i18n.getMessage("domainNotFound");
    }
  });

  loadAuthInfo(data => {
    if (data.email) document.getElementById('email').value = data.email;
    if (data.apiToken) document.getElementById('apiToken').value = data.apiToken;
    updateAuthButtonStyle();
  });

  document.getElementById('email').addEventListener('blur', e => {
    saveAuthInfo('email', e.target.value, updateAuthButtonStyle);
  });
  document.getElementById('apiToken').addEventListener('blur', e => {
    saveAuthInfo('apiToken', e.target.value, updateAuthButtonStyle);
  });
  document.getElementById('toggleAuthBtn').addEventListener('click', () => {
    const authC = document.getElementById('authContainer');
    authC.style.display = (!authC.style.display || authC.style.display === 'none') ? 'block' : 'none';
  });

  // 低速モードの確認
  function isLowSpeedMode() {
    const checkbox = document.getElementById('lowSpeedMode');
    return checkbox ? checkbox.checked : false;
  }

  // 「今見ているページ配下」用：起点コンテンツ(ID と種別)の取得
  function getStartContent() {
    const select = document.getElementById('contentSourceSelect');
    if (select.value === "page") {
      return detectContentFromUrl(window.currentPageUrl);
    }
    return null;
  }

  // 選択されたチェックボックスから、ダウンロード用の ID 一覧と種別マップを作る
  function collectSelection(checkboxes) {
    const pageIds = [];
    const pageTypes = {};
    checkboxes.forEach(chk => {
      pageIds.push(chk.dataset.pageId);
      pageTypes[chk.dataset.pageId] = chk.dataset.type || 'page';
    });
    return { pageIds, pageTypes };
  }

  // ページツリー表示用のマスター（全選択/解除）チェックボックス追加
  function addMasterCheckbox() {
    const container = document.getElementById('pageTreeContainer');
    const exist = document.getElementById('masterCheckbox');
    if (exist) exist.remove();
    const masterCheckbox = document.createElement('input');
    masterCheckbox.type = 'checkbox';
    masterCheckbox.id = 'masterCheckbox';
    masterCheckbox.addEventListener('change', (e) => {
      const allCheckboxes = container.querySelectorAll('.page-checkbox');
      allCheckboxes.forEach(chk => { chk.checked = e.target.checked; });
    });
    const label = document.createElement('label');
    label.htmlFor = 'masterCheckbox';
    label.textContent = '全てチェック/外す';
    container.parentNode.insertBefore(masterCheckbox, container);
    container.parentNode.insertBefore(label, container);
  }

  // 自動チェック伝播設定：pageTreeContainer 内の .page-checkbox に change イベントを追加
  function addCheckboxListeners() {
    const container = document.getElementById('pageTreeContainer');
    const checkboxes = container.querySelectorAll('.page-checkbox');
    checkboxes.forEach(chk => {
      chk.addEventListener('change', (e) => {
        propagateCheckbox(e.target, e.target.checked);
      });
    });
  }
  
  // propagateCheckbox: 指定されたチェックボックスから子孫すべての .page-checkbox に状態を伝播
  function propagateCheckbox(checkbox, checked) {
    const liElem = checkbox.closest('li');
    if (!liElem) return;
    const descendantCheckboxes = liElem.querySelectorAll('.page-checkbox');
    descendantCheckboxes.forEach(chk => {
      chk.checked = checked;
    });
  }

  // 通常モードでの読み込み
  document.getElementById('loadTreeBtn').addEventListener('click', async () => {
    showProgress();
    hideSiblingList();
    const domain = window.detectedDomain;
    const spaceKey = window.detectedSpaceKey;
    const email = document.getElementById('email').value;
    const apiToken = document.getElementById('apiToken').value;
    if (!domain || !spaceKey || !email || !apiToken) {
      alert(chrome.i18n.getMessage("missingInfo"));
      hideProgress();
      return;
    }
    const contentSource = document.getElementById('contentSourceSelect').value;
    let startPageId = null;
    let startType = null;
    if (contentSource === "page") {
      const start = getStartContent();
      if (!start) {
        alert(chrome.i18n.getMessage("pageIdNotExtracted", [window.currentPageUrl || ""]));
        hideProgress();
        return;
      }
      startPageId = start.id;
      startType = start.type;
    } else if (contentSource === "level") {
      hideProgress();
      return; // 階層指定は loadSiblingPages() 経由
    }
    try {
      if (startPageId) {
        totalPageCount = await getChildPageCountForCurrentPage(domain, startPageId, email, apiToken);
      } else {
        totalPageCount = await getTotalPageCount(domain, spaceKey, email, apiToken);
      }
    } catch (error) {
      console.error("Error fetching total page count:", error);
      totalPageCount = "unknown";
    }
    try {
      const treeResult = await fetchPageTree(domain, spaceKey, email, apiToken, startPageId, (inc)=> progressIncrement(inc, totalPageCount), isLowSpeedMode(), startType);
      window.spaceName = treeResult.spaceName;
      // ここで、ルートのタイトルを保存（今見ているページのタイトル）
      if (treeResult.tree && treeResult.tree.length > 0) {
        window.downloadRootTitle = treeResult.tree[0].title;
      }
      const container = document.getElementById('pageTreeContainer');
      container.innerHTML = "";
      container.appendChild(renderPageTree(treeResult.tree, container));
      addCheckboxListeners();
      addMasterCheckbox();
      if (treeResult.limitReached) {
        document.getElementById('progressBar').style.backgroundColor = 'red';
        document.getElementById('progressCount').textContent =
          chrome.i18n.getMessage("limitExceededMessage", [String(MAX_PAGES)]);
      }
    } catch (error) {
      console.error("Error fetching page tree:", error);
      document.getElementById('progressBar').style.backgroundColor = 'red';
      document.getElementById('progressCount').textContent = "Error: " + error.message;
      hideProgress();
    }
  });

  // プルダウン変更：階層指定モードの場合、siblingListContainer を表示
  document.getElementById('contentSourceSelect').addEventListener('change', async (e) => {
    if(e.target.value === "level") {
      await loadSiblingPages();
    } else {
      hideSiblingList();
    }
  });

  // 階層指定モード：選択したページ配下のみを読み込む
  document.getElementById('loadSelectedBtn').addEventListener('click', async () => {
    hideProgress();
    const siblingListContainer = document.getElementById('siblingListContainer');
    // 選択した sibling チェックボックスから、id と title を取得
    const selected = Array.from(siblingListContainer.querySelectorAll('.sibling-checkbox'))
      .filter(chk => chk.checked)
      .map(chk => ({ id: chk.dataset.pageId, title: chk.dataset.title, type: chk.dataset.type || 'page' }));
    if (selected.length === 0) {
      alert(chrome.i18n.getMessage("selectAtLeastOneSibling"));
      return;
    }
    // ファイル名作成：チェックされた各項目の title をアンダースコアで連結
    const nameChain = selected.map(item => item.title);
    const fileName = `${window.detectedSpaceKey}_${nameChain.join('_')}.md`;
    window.downloadFileName = fileName;
    // 各選択されたページの子孫総数の合計を取得
    let totalCount = 0;
    for (const item of selected) {
      try {
        const count = await getChildPageCountForCurrentPage(window.detectedDomain, item.id,
          document.getElementById('email').value, document.getElementById('apiToken').value);
        totalCount += count;
      } catch (error) {
        console.error("Error fetching child page count for", item.id, error);
      }
    }
    totalPageCount = totalCount;
    let combinedTree = [];
    for (const item of selected) {
      try {
        const treeResult = await fetchPageTree(window.detectedDomain, window.detectedSpaceKey,
          document.getElementById('email').value, document.getElementById('apiToken').value,
          item.id, (inc)=> progressIncrement(inc, totalPageCount), isLowSpeedMode(), item.type);
        combinedTree.push(...treeResult.tree);
      } catch (error) {
        console.error("Error fetching tree for sibling page", item.id, error);
      }
    }
    const container = document.getElementById('pageTreeContainer');
    container.innerHTML = "";
    combinedTree.forEach(t => container.appendChild(renderPageTree([t], container)));
    addCheckboxListeners();
    addMasterCheckbox();
    hideSiblingList();
    hideProgress();
  });

  // ダウンロードボタン：ファイル名生成
  document.getElementById('downloadBtn').addEventListener('click', () => {
    console.log('Download button clicked');
    const selected = Array.from(document.querySelectorAll('.page-checkbox'))
      .filter(chk => chk.checked);
    console.log('Selected checkboxes:', selected.length);
    if (!selected.length) {
      alert(chrome.i18n.getMessage("noPageSelected"));
      return;
    }
    let fileName = "";
    const contentSource = document.getElementById('contentSourceSelect').value;
    console.log('Content source:', contentSource);
    if (contentSource === "page") {
      // 今見ているページ配下のモード：ファイル名は「スペースキー_今見ているページのタイトル」
      fileName = `${window.detectedSpaceKey}_${window.downloadRootTitle || "page"}.md`;
    } else if (contentSource === "level") {
      fileName = window.downloadFileName || "download.md";
    } else {
      fileName = "download.md";
    }
    console.log('Generated filename:', fileName);
    const { pageIds, pageTypes } = collectSelection(selected);
    const messageData = {
      domain: window.detectedDomain,
      email: document.getElementById('email').value,
      apiToken: document.getElementById('apiToken').value,
      pageIds,
      pageTypes,
      spaceName: window.spaceName,
      fileName: fileName
    };
    console.log('Sending message to background:', messageData);
    chrome.runtime.sendMessage(messageData, res => {
      console.log('Response from background:', res);
      if (chrome.runtime.lastError) {
        console.error('Runtime error:', chrome.runtime.lastError);
      }
    });
  });

  // 保存ボタン（単体）
  document.getElementById('saveCurrentPageBtn').addEventListener('click', () => {
    // URL からコンテンツ ID と種別(page / folder / whiteboard / database / embed / blogpost)を判定
    const current = detectContentFromUrl(window.currentPageUrl);
    if (!current) {
      alert(chrome.i18n.getMessage("pageIdNotExtracted", [window.currentPageUrl || ""]));
      return;
    }
    chrome.runtime.sendMessage({
      domain: window.detectedDomain,
      email: document.getElementById('email').value,
      apiToken: document.getElementById('apiToken').value,
      pageIds: [current.id],
      pageTypes: { [current.id]: current.type }
    }, res => console.log(res && res.message));
  });

  // Database API Test Button Event Handler
  document.getElementById('testDatabaseApiBtn').addEventListener('click', async () => {
    const resultsDiv = document.getElementById('apiTestResults');
    resultsDiv.innerHTML = '<div style="color: blue;">🔍 Testing Database APIs...</div>';
    
    try {
      // Get current page ID
      let pageId = null;
      if (window.currentPageUrl) {
        // Try pages pattern first
        let matches = window.currentPageUrl.match(/pages\/(\d+)/);
        if (matches) {
          pageId = matches[1];
        } else {
          // Try database pattern
          matches = window.currentPageUrl.match(/database\/(\d+)/);
          if (matches) pageId = matches[1];
        }
      }
      
      if (!pageId) {
        resultsDiv.innerHTML = '<div style="color: red;">❌ Could not extract page ID from current URL</div>';
        return;
      }
      
      // Get auth info
      loadAuthInfo((authInfo) => {
        if (!authInfo.email || !authInfo.apiToken) {
          resultsDiv.innerHTML = '<div style="color: red;">❌ Please set authentication information first</div>';
          return;
        }
        
        // Send message to background script to run API tests
        chrome.runtime.sendMessage({
          action: 'testDatabaseAPI',
          domain: window.detectedDomain,
          email: authInfo.email,
          apiToken: authInfo.apiToken,
          pageId: pageId
        }, (response) => {
          if (response.success) {
            let html = '<div style="color: green;">✅ API Test Complete</div>';
            html += `<div style="margin: 5px 0;"><strong>Page ID:</strong> ${pageId}</div>`;
            
            response.results.forEach(result => {
              const color = result.success ? 'green' : 'red';
              const icon = result.success ? '✅' : '❌';
              html += `<div style="margin: 5px 0; color: ${color};">`;
              html += `${icon} <strong>${result.name}</strong><br>`;
              html += `Status: ${result.status}<br>`;
              
              if (result.success && result.dataSize) {
                html += `Data Size: ${result.dataSize} chars<br>`;
              }
              if (result.databaseItems !== undefined) {
                html += `Database Items: ${result.databaseItems}<br>`;
              }
              if (result.hasData) {
                html += `<span style="color: orange;">📊 Contains Database Data!</span><br>`;
              }
              if (result.error) {
                html += `Error: ${result.error.substring(0, 100)}...<br>`;
              }
              html += '</div>';
            });
            
            resultsDiv.innerHTML = html;
          } else {
            resultsDiv.innerHTML = `<div style="color: red;">❌ Test failed: ${response.error}</div>`;
          }
        });
      });
      
    } catch (error) {
      resultsDiv.innerHTML = `<div style="color: red;">❌ Error: ${error.message}</div>`;
    }
  });
});
