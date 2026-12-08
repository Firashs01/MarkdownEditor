/* ==========================================================================
   Markdown Studio — sidebar
   Folder tree navigation, file filtering, and a source-aware outline.
   ========================================================================== */

function element(id) {
  return document.getElementById(id);
}

function pluralize(count, singular, plural = `${singular}s`) {
  return count === 1 ? singular : plural;
}

export function createSidebar({ onOpenFolder, onRefresh, onFileSelect, onOutlineSelect }) {
  const filesTab = element('filesTab');
  const outlineTab = element('outlineTab');
  const filesPanel = element('filesPanel');
  const outlinePanel = element('outlinePanel');
  const filesTools = element('filesTools');
  const folderBar = element('folderBar');
  const folderName = element('folderName');
  const folderCount = element('folderCount');
  const fileTree = element('fileTree');
  const fileEmpty = element('fileEmpty');
  const fileSearchEmpty = element('fileSearchEmpty');
  const fileSearch = element('fileSearch');
  const clearSearchBtn = element('clearSearchBtn');
  const outlineList = element('outlineList');
  const outlineEmpty = element('outlineEmpty');
  const outlineCount = element('outlineCount');
  const outlineTabCount = element('outlineTabCount');
  const openFolderBtn = element('openFolderBtn');
  const refreshFolderBtn = element('refreshFolderBtn');
  const emptyOpenFolderBtn = element('emptyOpenFolderBtn');

  const searchEmptyTitle = fileSearchEmpty.querySelector('.sidebar-empty__title');
  const searchEmptyText = fileSearchEmpty.querySelector('.sidebar-empty__text');

  let folder = null;
  let activePath = null;
  let activeTab = 'files';
  let query = '';
  let outline = [];
  let activeOutlineId = null;
  const expanded = new Set();
  const nodeIndex = new Map();

  function getFolderNodes(nodes) {
    const paths = [];
    const walk = (items) => {
      for (const node of items) {
        if (node.type === 'folder') {
          paths.push(node.path);
          walk(node.children);
        }
      }
    };
    walk(nodes);
    return paths;
  }

  function filterNodes(nodes, needle) {
    const result = [];
    for (const node of nodes) {
      if (node.type === 'file') {
        if (node.name.toLocaleLowerCase().includes(needle)) result.push(node);
        continue;
      }

      const matchingChildren = filterNodes(node.children, needle);
      if (node.name.toLocaleLowerCase().includes(needle)) {
        result.push(node);
      } else if (matchingChildren.length > 0) {
        result.push({ ...node, children: matchingChildren });
      }
    }
    return result;
  }

  function makeTreeRow({ node, depth, isFolder, isOpen }) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `tree-row${node.type === 'file' ? ' tree-row--file' : ' tree-row--folder'}`;
    row.dataset.path = node.path;
    row.dataset.kind = node.type;
    row.style.setProperty('--depth', String(depth));
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', String(depth + 1));

    if (isFolder) {
      row.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      const chevron = document.createElement('span');
      chevron.className = 'tree-row__chevron';
      chevron.innerHTML = '<svg class="icon"><use href="#i-chevron-right"></use></svg>';
      row.appendChild(chevron);

      const icon = document.createElement('span');
      icon.className = 'tree-row__icon';
      icon.innerHTML = '<svg class="icon"><use href="#i-folder"></use></svg>';
      row.appendChild(icon);
    } else {
      const spacer = document.createElement('span');
      spacer.className = 'tree-row__chevron';
      spacer.setAttribute('aria-hidden', 'true');
      row.appendChild(spacer);

      const icon = document.createElement('span');
      icon.className = 'tree-row__icon';
      icon.innerHTML = '<svg class="icon"><use href="#i-file"></use></svg>';
      row.appendChild(icon);
    }

    const label = document.createElement('span');
    label.className = 'tree-row__label';
    label.textContent = node.name;
    row.appendChild(label);
    row.title = node.path;

    if (activePath === node.path) {
      row.classList.add('is-active');
      row.setAttribute('aria-current', 'page');
    }

    nodeIndex.set(node.path, node);
    return row;
  }

  function buildNodes(nodes, depth, forceOpen = false) {
    const fragment = document.createDocumentFragment();

    for (const node of nodes) {
      if (node.type === 'file') {
        fragment.appendChild(makeTreeRow({ node, depth, isFolder: false, isOpen: false }));
        continue;
      }

      const isOpen = forceOpen || expanded.has(node.path);
      const group = document.createElement('div');
      group.className = 'tree-folder';

      group.appendChild(makeTreeRow({ node, depth, isFolder: true, isOpen }));

      const children = document.createElement('div');
      children.className = 'tree-children';
      children.setAttribute('role', 'group');
      children.hidden = !isOpen;
      children.appendChild(buildNodes(node.children, depth + 1, forceOpen));
      group.appendChild(children);
      fragment.appendChild(group);
    }

    return fragment;
  }

  function renderTree() {
    nodeIndex.clear();
    fileTree.replaceChildren();

    if (!folder) {
      folderBar.hidden = true;
      filesTools.hidden = true;
      fileTree.hidden = true;
      fileSearchEmpty.hidden = true;
      fileEmpty.hidden = false;
      return;
    }

    filesTools.hidden = activeTab !== 'files';
    folderBar.hidden = false;
    folderName.textContent = folder.name;
    folderName.title = folder.path;
    folderCount.textContent = `${folder.fileCount} ${pluralize(folder.fileCount, 'file')}`;

    const needle = query.trim().toLocaleLowerCase();
    const nodes = needle ? filterNodes(folder.children, needle) : folder.children;

    if (nodes.length === 0) {
      fileTree.hidden = true;
      fileEmpty.hidden = true;
      fileSearchEmpty.hidden = false;

      if (needle) {
        searchEmptyTitle.textContent = 'No matches';
        searchEmptyText.textContent = 'Try a shorter file name.';
      } else {
        searchEmptyTitle.textContent = 'No Markdown files';
        searchEmptyText.textContent = 'Add .md or .markdown files to this folder.';
      }
      return;
    }

    fileEmpty.hidden = true;
    fileSearchEmpty.hidden = true;
    fileTree.hidden = false;
    fileTree.appendChild(buildNodes(nodes, 0, Boolean(needle)));
  }

  function setFolder(nextFolder, { resetExpanded = false } = {}) {
    folder = nextFolder || null;
    nodeIndex.clear();
    query = '';
    fileSearch.value = '';
    clearSearchBtn.hidden = true;

    if (folder && resetExpanded) {
      expanded.clear();
      for (const node of folder.children || []) {
        if (node.type === 'folder') expanded.add(node.path);
      }
    }

    activePath = activePath || null;
    renderTree();
  }

  function setActiveFile(filePath) {
    activePath = filePath || null;
    if (!folder) return;
    fileTree.querySelectorAll('.tree-row').forEach((row) => {
      const isActive = row.dataset.kind === 'file' && row.dataset.path === activePath;
      row.classList.toggle('is-active', isActive);
      if (isActive) row.setAttribute('aria-current', 'page');
      else row.removeAttribute('aria-current');
    });
  }

  function setTab(tab) {
    if (tab !== 'files' && tab !== 'outline') return;
    activeTab = tab;

    const isFiles = tab === 'files';
    filesTab.classList.toggle('is-active', isFiles);
    filesTab.setAttribute('aria-selected', String(isFiles));
    outlineTab.classList.toggle('is-active', !isFiles);
    outlineTab.setAttribute('aria-selected', String(!isFiles));
    filesPanel.hidden = !isFiles;
    outlinePanel.hidden = isFiles;

    if (isFiles) {
      filesTools.hidden = !folder;
    } else {
      filesTools.hidden = true;
    }

    if (!isFiles && activeOutlineId) {
      requestAnimationFrame(() => scrollActiveOutlineIntoView());
    }
  }

  function renderOutline() {
    outlineList.replaceChildren();
    const count = outline.length;
    outlineCount.textContent = String(count);
    outlineTabCount.textContent = String(count);

    if (count === 0) {
      outlineEmpty.hidden = false;
      outlineList.hidden = true;
      activeOutlineId = null;
      return;
    }

    outlineEmpty.hidden = true;
    outlineList.hidden = false;
    const fragment = document.createDocumentFragment();

    for (const heading of outline) {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'outline-link';
      link.dataset.headingId = heading.id;
      link.dataset.level = String(heading.level);
      link.style.setProperty('--level', String(heading.level));
      link.setAttribute(
        'aria-label',
        `${'H'.concat(String(heading.level))}: ${heading.text}`,
      );

      const text = document.createElement('span');
      text.className = 'outline-link__text';
      text.textContent = heading.text;
      link.appendChild(text);
      link.title = heading.text;
      fragment.appendChild(link);
    }

    outlineList.appendChild(fragment);

    if (activeOutlineId && !outline.some((heading) => heading.id === activeOutlineId)) {
      activeOutlineId = null;
    }
    updateOutlineSelection();
  }

  function setOutline(headings) {
    outline = Array.isArray(headings) ? headings : [];
    renderOutline();
  }

  function updateOutlineSelection() {
    outlineList.querySelectorAll('.outline-link').forEach((link) => {
      const isActive = link.dataset.headingId === activeOutlineId;
      link.classList.toggle('is-active', isActive);
      if (isActive) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
  }

  function scrollActiveOutlineIntoView() {
    if (!activeOutlineId) return;
    const active = [...outlineList.querySelectorAll('.outline-link')].find(
      (link) => link.dataset.headingId === activeOutlineId,
    );
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  function setActiveOutline(headingId) {
    if (activeOutlineId === headingId) return;
    activeOutlineId = headingId || null;
    updateOutlineSelection();
    if (activeTab === 'outline' && activeOutlineId) {
      scrollActiveOutlineIntoView();
    }
  }

  function clearSearch() {
    query = '';
    fileSearch.value = '';
    clearSearchBtn.hidden = true;
    renderTree();
    fileSearch.focus();
  }

  function focusSearch() {
    setTab('files');
    if (!folder) return false;
    fileSearch.focus();
    fileSearch.select();
    return true;
  }

  function updateQuery(value) {
    query = value;
    clearSearchBtn.hidden = !value;
    renderTree();
  }

  function openSelectedFolder() {
    onOpenFolder?.();
  }

  filesTab.addEventListener('click', () => setTab('files'));
  outlineTab.addEventListener('click', () => setTab('outline'));
  openFolderBtn.addEventListener('click', openSelectedFolder);
  emptyOpenFolderBtn.addEventListener('click', openSelectedFolder);
  refreshFolderBtn.addEventListener('click', () => onRefresh?.());

  fileSearch.addEventListener('input', () => updateQuery(fileSearch.value));
  fileSearch.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (query) clearSearch();
      else fileSearch.blur();
    }
  });
  clearSearchBtn.addEventListener('click', clearSearch);

  fileTree.addEventListener('click', (event) => {
    const row = event.target.closest('.tree-row');
    if (!row) return;

    const path = row.dataset.path;
    const node = nodeIndex.get(path);
    if (!node) return;

    if (node.type === 'folder') {
      const group = row.closest('.tree-folder');
      const children = group?.querySelector(':scope > .tree-children');
      if (!children) return;
      const isOpen = row.getAttribute('aria-expanded') === 'true';
      row.setAttribute('aria-expanded', String(!isOpen));
      children.hidden = isOpen;
      if (isOpen) expanded.delete(path);
      else expanded.add(path);
      return;
    }

    onFileSelect?.(node);
  });

  outlineList.addEventListener('click', (event) => {
    const link = event.target.closest('.outline-link');
    if (!link) return;
    const heading = outline.find((item) => item.id === link.dataset.headingId);
    if (!heading) return;
    setActiveOutline(heading.id);
    onOutlineSelect?.(heading);
  });

  renderTree();
  renderOutline();
  setTab('files');

  return {
    setFolder,
    setActiveFile,
    setOutline,
    setActiveOutline,
    setTab,
    getActiveTab: () => activeTab,
    clearSearch,
    focusSearch,
    getFolder: () => folder,
    expandAllFolders() {
      if (!folder) return;
      for (const path of getFolderNodes(folder.children)) expanded.add(path);
      renderTree();
    },
  };
}
