const endpoint = 'https://sheets.googleapis.com/v4/spreadsheets/1mKVKT_hufoeek59r8FiRFJMENNMEO2WhqZRE3MfBMx0';
const libraryTab = 'Hanzi Library';
const columns = ['Action', 'Collection ID', 'Collection', 'Card ID', 'Front', 'Back', 'Style'];
const libraryRange = encodeURIComponent("'" + libraryTab + "'!A:G");
const shell = $('.app-shell');
const gate = $('#sheetsDialog');
const status = $('#sheetsStatus');
const clientInput = $('#sheetsClient');
let token = '';
let confirmed = { collections: [] };
let busy = false;
try {
  clientInput.value = localStorage.getItem('hanzi-sheets-client-id') || '';
  localStorage.removeItem('hanzi-sheets-api-key');
} catch {}

function lock(message = '') {
  shell.inert = true;
  status.textContent = message;
  if (!gate.open) gate.showModal();
}
gate.oncancel = event => event.preventDefault();
shell.inert = true;
if (!clientInput.value) lock();

async function sheets(path, body) {
  const response = await fetch(endpoint + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) })
  });
  const result = await response.json();
  if (response.status === 401) { try { sessionStorage.removeItem('hanzi-google-session'); } catch {} }
  if (!response.ok) throw new Error(result.error?.message || String(response.status));
  return result;
}

function changes(previous, next) {
  const records = [];
  const remaining = new Set(next.collections.map(item => item.id));
  for (const item of previous.collections) {
    if (!remaining.has(item.id)) records.push(['delete collection', item.id]);
  }
  const old = new Map(previous.collections.map(item => [item.id, item]));
  for (const item of next.collections) {
    const before = old.get(item.id);
    if (!before || item.name !== before.name) records.push(['collection', item.id, item.name]);
    const cards = new Map(before?.cards.map(card => [card.id, card]));
    for (const card of item.cards) {
      const prior = cards.get(card.id);
      if (!prior || ['front','back','style'].some(field => card[field] !== prior[field])) {
        records.push(['card', item.id, '', card.id, card.front, card.back, card.style || 'paper']);
      }
      cards.delete(card.id);
    }
    for (const id of cards.keys()) records.push(['delete card', item.id, '', id]);
  }
  return records;
}

async function loadLibrary() {
  const result = await sheets('/values/' + libraryRange);
  const [header, ...records] = result.values || [];
  if (JSON.stringify(header) !== JSON.stringify(columns)) throw new Error('Trang Hanzi Library có cấu trúc khác. Kiểm tra hàng tiêu đề.');
  const collections = new Map();
  for (const [action, id, name, cardId, front = '', back = '', style = 'paper'] of records) {
    const item = collections.get(id);
    if (action === 'collection') {
      if (item) item.name = name;
      else collections.set(id, { id, name, cards: new Map() });
    } else if (action === 'delete collection') collections.delete(id);
    else if (action === 'card' && item) item.cards.set(cardId, { id: cardId, front, back, style });
    else if (action === 'delete card' && item) item.cards.delete(cardId);
  }
  data = { collections: Array.from(collections.values(), item => ({ ...item, cards: [...item.cards.values()] })) };
  confirmed = structuredClone(data);
  if (!currentCollection()) activeId = data.collections[data.collections.length - 1]?.id || null;
  render();
}

async function initializeLibrary() {
  const meta = await sheets('?fields=sheets(properties(title,sheetId))');
  if (!meta.sheets.some(tab => tab.properties.title === libraryTab)) {
    const initial = [columns];
    for (const {properties} of meta.sheets) {
      if (!/^Flashcards \d+$/.test(properties.title)) continue;
      const range = encodeURIComponent("'" + properties.title + "'!A:C");
      const [header, ...rows] = (await sheets('/values/' + range)).values || [];
      if (header?.join('|') !== 'Bộ thẻ|Mặt trước|Mặt sau' || !rows.length) continue;
      const id = 'export-' + properties.sheetId;
      initial.push(['collection', id, rows[0][0] || properties.title]);
      rows.forEach((row, i) => initial.push(['card', id, '', id + '-' + i, row[1] || '', row[2] || '', 'paper']));
    }
    const sheetId = crypto.getRandomValues(new Uint32Array(1))[0] >>> 1;
    try {
      await sheets(':batchUpdate', { requests: [
        { addSheet: { properties: { sheetId, title: libraryTab, gridProperties: {rowCount: Math.max(1000, initial.length), columnCount: 7} } } },
        { updateCells: { start: {sheetId, rowIndex: 0, columnIndex: 0}, fields: 'userEnteredValue',
          rows: initial.map(row => ({ values: row.map(stringValue => ({userEnteredValue: {stringValue}})) })) } }
      ] });
    } catch (error) {
      const latest = await sheets('?fields=sheets(properties(title))');
      if (!latest.sheets.some(tab => tab.properties.title === libraryTab)) throw error;
    }
  }
  await loadLibrary();
}

async function saveChanges() {
  shell.inert = true;
  $('.save-state').textContent = 'Đang lưu…';
  try {
    const values = changes(confirmed, data);
    if (values.length) await sheets('/values/' + libraryRange + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS', { values });
    await loadLibrary();
    shell.inert = false;
    return true;
  } catch (error) {
    data = structuredClone(confirmed);
    lock('Chưa xác nhận được thay đổi. Kết nối lại để tải dữ liệu từ bảng. ' + error.message);
    return false;
  } finally {
    $('.save-state').textContent = 'Google Sheets';
  }
}

$('#sheetsBtn').onclick = () => lock();
async function connect(interactive = false) {
  if (busy) return;
  const clientId = clientInput.value.trim();
  if (!clientId) { lock(); return; }
  try { localStorage.setItem('hanzi-sheets-client-id', clientId); } catch {}
  busy = true;
  const button = $('#sheetsAccountForm').querySelector('button');
  button.disabled = true;
  try {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    if (location.protocol !== 'https:' && !(location.protocol === 'http:' && local)) {
      throw new Error('Mở app tại http://localhost:5500 hoặc bằng địa chỉ HTTPS.');
    }
    if (!window.google?.accounts?.oauth2) {
      throw new Error('Trình duyệt chưa tải được thư viện đăng nhập Google. Chờ một chút rồi bấm Kết nối Google lần nữa. Nếu vẫn lỗi, kiểm tra kết nối tới accounts.google.com.');
    }
    status.textContent = 'Đang kết nối Google…';
    token = await new Promise((resolve, reject) => {
      const client = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId, scope: 'https://www.googleapis.com/auth/spreadsheets',
        callback: result => {
          if (!result.access_token) {
            reject(new Error(result.error_description || 'Google authorization failed.'));
            return;
          }
          try {
            sessionStorage.setItem('hanzi-google-session', JSON.stringify({
              clientId, token: result.access_token,
              expiresAt: Date.now() + Number(result.expires_in || 0) * 1000
            }));
          } catch {}
          resolve(result.access_token);
        },
        error_callback: () => reject(new Error('Chưa hoàn tất đăng nhập Google.'))
      });
      client.requestAccessToken({ prompt: interactive ? 'select_account' : '' });
    });
    await initializeLibrary();
    gate.close();
    shell.inert = false;
  } catch (error) { lock(interactive ? error.message : 'Phiên Google cần được kết nối lại.'); }
  finally { busy = false; button.disabled = false; }
}
$('#sheetsAccountForm').onsubmit = event => {
  event.preventDefault();
  connect(true);
};
async function restoreSession() {
  try {
    const saved = JSON.parse(sessionStorage.getItem('hanzi-google-session') || 'null');
    if (!saved || saved.clientId !== clientInput.value.trim() ||
        typeof saved.token !== 'string' || !saved.token ||
        !(saved.expiresAt > Date.now() + 60000)) {
      sessionStorage.removeItem('hanzi-google-session');
      lock();
      return;
    }
    token = saved.token;
    await initializeLibrary();
    gate.close();
    shell.inert = false;
  } catch (error) {
    lock(error.message);
  }
}
if (clientInput.value) restoreSession();
