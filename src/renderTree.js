// src/renderTree.js

// page 以外の種別に付けるバッジの表示名
const TYPE_LABELS = {
  blogpost: 'blog',
  folder: 'folder',
  whiteboard: 'whiteboard',
  database: 'database',
  embed: 'link'
};

export function renderPageTree(treeData, container) {
  const ul = document.createElement('ul');
  treeData.forEach(node => {
    const type = node.type || 'page';
    const li = document.createElement('li');
    li.classList.add('top-level');
    li.classList.add(`type-${type}`);
    li.setAttribute('data-title', node.title);

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.classList.add('page-checkbox');
    checkbox.dataset.pageId = node.id;
    checkbox.dataset.title = node.title;
    checkbox.dataset.type = type;

    const titleSpan = document.createElement('span');
    titleSpan.classList.add('page-title');
    titleSpan.textContent = node.title;

    li.appendChild(checkbox);
    if (TYPE_LABELS[type]) {
      const badge = document.createElement('span');
      badge.classList.add('type-badge');
      badge.textContent = TYPE_LABELS[type];
      li.appendChild(badge);
    }
    li.appendChild(titleSpan);

    if (node.children && node.children.length > 0) {
      li.appendChild(renderPageTree(node.children, container));
    }
    ul.appendChild(li);
  });
  return ul;
}
