var vscode = require('vscode');
var renderTableInOutputChannel = require('./view');
var fzCalculator = require('filesize-calculator');

var window = vscode.window;
var workspace = vscode.workspace;

var cachedLocation = 'left';

var statusBarItem, oc, info, config, isShowingDetailedInfo;

var lastUri;

// Tabs API is stable since VS Code 1.67, older versions throw or return undefined
var hasTabsApi;
try {
  hasTabsApi = Boolean(window.tabGroups);
} catch (e) {
  hasTabsApi = false;
}

function updateConfig() {
  var configuration = workspace.getConfiguration('filesize');
  config = {
    useDecimal: configuration.get('useDecimal'),
    use24HourFormat: configuration.get('use24HourFormat'),
    showGzip: configuration.get('showGzip'),
    showBrotli: configuration.get('showBrotli'),
    showGzipInStatusBar: configuration.get('showGzipInStatusBar'),
    showBrotliInStatusBar: configuration.get('showBrotliInStatusBar'),
    showRawInBytes: configuration.get('showRawInBytes'),
    displayInfoOnTheRightSideOfStatusBar: configuration.get('displayInfoOnTheRightSideOfStatusBar')
  };
  updateStatusBarItem();
  return config;
}

function showStatusBarItem(newInfo) {
  info = fzCalculator.addPrettySize(newInfo, config);
  if (info && info.prettySize) {
    if (config.showGzipInStatusBar || config.showBrotliInStatusBar) {
      statusBarItem.text = `Raw: ${info.prettySize}`;
    } else {
      statusBarItem.text = info.prettySize;
    }
    if (config.showGzipInStatusBar) {
      info = fzCalculator.addGzipSize(info, config);
      statusBarItem.text += ` | Gz: ${info.gzipSize}`;
    }
    if (config.showBrotliInStatusBar) {
      info = fzCalculator.addBrotliSize(info, config);
      statusBarItem.text += ` | Br: ${info.brotliSize}`;
    }
    statusBarItem.show();
  }
}

function hideStatusBarItem() {
  hideDetailedInfo();
  statusBarItem.text = '';
  statusBarItem.hide();
}

// Update simple info in the status bar
function updateStatusBarItem() {
  // Check where to display the status bar
  var location = config.displayInfoOnTheRightSideOfStatusBar ? 'right' : 'left';
  // Set up statusBarItem
  if (cachedLocation !== location) {
    cachedLocation = location;
    if (location === 'right') {
      statusBarItem = window.createStatusBarItem(vscode.StatusBarAlignment.Right, 1);
    } else {
      statusBarItem = window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1);
    }
    statusBarItem.command = 'extension.toggleFilesizeInfo';
    statusBarItem.tooltip = 'Current file size - Click to toggle more info';
  }
  var currentUri = getActiveUri();
  lastUri = currentUri;
  try {
    if (currentUri && currentUri.scheme === 'file') {
      hideDetailedInfo();
      showStatusBarItem(fzCalculator.loadFileInfoSync(currentUri.fsPath));
    } else {
      if (!currentUri || currentUri.scheme !== 'output') hideStatusBarItem();
    }
  } catch (e) {
    hideStatusBarItem();
  }
}

// Get the URI of the active editor
function getActiveUri() {
  var editor = window.activeTextEditor;
  var editorUri = editor ? editor.document.uri : undefined;
  // Keep the output panel so the detailed info stays open, and prefer text files
  // over the active tab, which VS Code before 1.135 can report stale
  if (editorUri && (editorUri.scheme === 'output' || editorUri.scheme === 'file')) return editorUri;
  if (hasTabsApi) {
    var activeTab = window.tabGroups.activeTabGroup.activeTab;
    var input = activeTab && activeTab.input;
    if (input && input.uri) return input.uri;
  }
  return editorUri;
}

// Only update when the file in focus changed
function updateIfActiveUriChanged() {
  if (String(getActiveUri()) !== String(lastUri)) updateStatusBarItem();
}

// Custom editors have no save event, a clean active tab is the closest signal
function onTabsChanged(event) {
  var activeCustomEditorClean = event.changed.some(function (tab) {
    return tab.isActive && tab.group.isActive && !tab.isDirty && tab.input instanceof vscode.TabInputCustom;
  });
  if (activeCustomEditorClean) {
    updateStatusBarItem();
  } else {
    updateIfActiveUriChanged();
  }
}

function onNotebookSaved(notebook) {
  if (String(notebook.uri) === String(lastUri)) updateStatusBarItem();
}

// Refresh non-text editors and notebooks when the window regains focus
function onWindowStateChanged(state) {
  var editor = window.activeTextEditor;
  if (state.focused && (!editor || editor.document.uri.scheme !== 'file')) updateStatusBarItem();
}

// Show detailed filesize info in the OC
function showDetailedInfo() {
  if (info && info.prettySize) {
    info = config.showGzip ? fzCalculator.addGzipSize(info, config) : info;
    info = config.showBrotli ? fzCalculator.addBrotliSize(info, config) : info;
    info = fzCalculator.addMimeTypeInfo(info);
    info = fzCalculator.addPrettyDateInfo(info, config);
    const table = [];
    if (info.prettySize) table.push({ header: 'Size', content: info.prettySize });
    if (info.size && config.showRawInBytes) table.push({ header: 'Raw size', content: info.size + ' bytes' });
    if (info.gzipSize) table.push({ header: 'Gzipped', content: info.gzipSize });
    if (info.brotliSize) table.push({ header: 'Brotli', content: info.brotliSize });
    if (info.mimeType) table.push({ header: 'Mime type', content: info.mimeType });
    if (info.prettyDateCreated) table.push({ header: 'Created', content: info.prettyDateCreated });
    if (info.prettyDateChanged) table.push({ header: 'Changed', content: info.prettyDateChanged });
    renderTableInOutputChannel(oc, info.absolutePath, table);
  } else {
    oc.clear();
    oc.appendLine('No file information available for this context!');
  }
  oc.show(true);
  isShowingDetailedInfo = true;
}

function hideDetailedInfo() {
  oc.hide();
  isShowingDetailedInfo = false;
}

function toggleDetailedInfo() {
  if (isShowingDetailedInfo) {
    hideDetailedInfo();
  } else {
    showDetailedInfo();
  }
}

// Called when VS Code activates the extension
function activate(context) {
  console.log('filesize is active');

  // Set up statusBarItem
  statusBarItem = window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1);
  statusBarItem.command = 'extension.toggleFilesizeInfo';
  statusBarItem.tooltip = 'Current file size - Click to toggle more info';

  // Global OutputChannel to be used for the extension detailed info
  oc = window.createOutputChannel('filesize');

  // Update handlers
  var onSave = workspace.onDidSaveTextDocument(updateStatusBarItem);
  var onActiveEditorChanged = window.onDidChangeActiveTextEditor(updateStatusBarItem);
  var onChangeConfig = workspace.onDidChangeConfiguration(updateConfig);

  // Show detailed info through custom command
  var command = vscode.commands.registerCommand('extension.toggleFilesizeInfo', toggleDetailedInfo);

  // Register disposables that get disposed when deactivating
  context.subscriptions.push(onSave);
  context.subscriptions.push(onChangeConfig);
  context.subscriptions.push(onActiveEditorChanged);
  context.subscriptions.push(command);

  if (hasTabsApi) {
    context.subscriptions.push(window.tabGroups.onDidChangeTabs(onTabsChanged));
    context.subscriptions.push(window.tabGroups.onDidChangeTabGroups(updateIfActiveUriChanged));
    context.subscriptions.push(window.onDidChangeWindowState(onWindowStateChanged));
    context.subscriptions.push(workspace.onDidSaveNotebookDocument(onNotebookSaved));
  }

  // Set default config
  updateConfig();
}

// Called when VS Code deactivates the extension
function deactivate() {
  try {
    if (oc) {
      oc.clear();
      oc.dispose();
    }
    if (statusBarItem) {
      statusBarItem.hide();
      statusBarItem.dispose();
    }
    oc = null;
    statusBarItem = null;
    config = null;
    info = null;
  } catch(e) {
    console.log('Error disposing filesize disposable when deactivating');
  }
  return undefined;
}

module.exports = {
  activate: activate,
  deactivate: deactivate
};
