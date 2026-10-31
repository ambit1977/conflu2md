// src/siblingLoader.js
import {
  detectContentFromUrl,
  buildAuthHeader,
  getContentMeta,
  fetchDirectChildren,
  fetchSpaceRootNodes
} from './contentTree.js';

const TYPE_LABELS = {
  blogpost: 'blog',
  folder: 'folder',
  whiteboard: 'whiteboard',
  database: 'database',
  embed: 'link'
};

/**
 * 「階層を指定して読込」用：今見ているコンテンツと同じ階層にあるコンテンツ一覧を表示する。
 * 親がない(スペース直下の)場合はスペース直下のコンテンツ一覧を表示する。
 */
export async function loadSiblingPages() {
    const domain = window.detectedDomain;
    const spaceKey = window.detectedSpaceKey;
    const email = document.getElementById('email').value;
    const apiToken = document.getElementById('apiToken').value;
    const authHeader = buildAuthHeader(email, apiToken);

    const current = detectContentFromUrl(window.currentPageUrl);

    let siblings;
    try {
      let parent = null;
      if (current) {
        const meta = await getContentMeta(domain, current.type, current.id, authHeader);
        if (meta.parentId) {
          parent = { id: meta.parentId, type: meta.parentType || 'page' };
        }
      }
      if (parent) {
        siblings = await fetchDirectChildren(domain, parent.type, parent.id, authHeader);
      } else {
        // スペースホームなど、親を持たないコンテンツ → スペース直下の一覧
        siblings = await fetchSpaceRootNodes(domain, spaceKey, authHeader, { includeBlogposts: false });
      }
    } catch (error) {
      console.error("Error loading sibling contents:", error);
      alert("同階層ページの取得に失敗しました。");
      return;
    }

    const siblingListContainer = document.getElementById('siblingListContainer');
    siblingListContainer.innerHTML = "";
    addSiblingMasterCheckbox();
    const instruction = document.createElement('div');
    instruction.style.color = 'red';
    instruction.textContent = chrome.i18n.getMessage("selectLevelInstruction", ["ページリストを読み込みたい階層にチェックを入れてください"]);
    siblingListContainer.appendChild(instruction);

    siblings.forEach(sibling => {
      const wrapper = document.createElement('div');
      wrapper.classList.add('sibling-wrapper');
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.classList.add('sibling-checkbox');
      checkbox.dataset.pageId = sibling.id;
      checkbox.dataset.title = sibling.title;
      checkbox.dataset.type = sibling.type || 'page';
      label.appendChild(checkbox);
      if (TYPE_LABELS[sibling.type]) {
        const badge = document.createElement('span');
        badge.classList.add('type-badge');
        badge.textContent = TYPE_LABELS[sibling.type];
        label.appendChild(badge);
      }
      label.append(" " + sibling.title);
      wrapper.appendChild(label);
      siblingListContainer.appendChild(wrapper);
    });
    siblingListContainer.style.display = 'block';
    document.getElementById('loadSelectedBtn').style.display = 'inline-block';
  }

  export function hideSiblingList() {
    const siblingListContainer = document.getElementById('siblingListContainer');
    siblingListContainer.innerHTML = "";
    siblingListContainer.style.display = 'none';
    document.getElementById('loadSelectedBtn').style.display = 'none';
  }

  function addSiblingMasterCheckbox() {
    const container = document.getElementById('siblingListContainer');
    const exist = container.querySelector('#siblingMasterCheckbox');
    if (exist) exist.remove();
    const masterCheckbox = document.createElement('input');
    masterCheckbox.type = 'checkbox';
    masterCheckbox.id = 'siblingMasterCheckbox';
    masterCheckbox.addEventListener('change', (e) => {
      const checkboxes = container.querySelectorAll('.sibling-checkbox');
      checkboxes.forEach(chk => { chk.checked = e.target.checked; });
    });
    const label = document.createElement('label');
    label.htmlFor = 'siblingMasterCheckbox';
    label.textContent = '全てチェック/外す';
    container.insertBefore(masterCheckbox, container.firstChild);
    container.insertBefore(label, container.firstChild);
  }

  export { addSiblingMasterCheckbox };
