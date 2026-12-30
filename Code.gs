/**
 * 個人健身資料紀錄與視覺化系統 - Google Apps Script 後端 (GitHub 儲存版)
 *
 * 功能：
 * 1. doGet() 回傳單頁式 RWD 前端介面 (index.html)，維持原 Web App 網址不變
 * 2. 所有健身紀錄改以 JSON 格式儲存於 GitHub Repository（預設 data/records.json）
 * 3. 透過 PropertiesService 安全保存 GitHub Token（絕不暴露於前端）
 * 4. 內建 migrateSheetToGitHub() 可將原 Google 試算表既有資料一次搬移至 GitHub
 */

const DEFAULT_BRANCH = 'main';
const DEFAULT_DATA_PATH = 'data/records.json';
const LEGACY_SHEET_NAME = '健身紀錄';

/**
 * 網頁應用程式入口
 */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('FitLog 健身紀錄與視覺化')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * 設定 GitHub 連線參數（存入 ScriptProperties，僅後端可見）
 * 可在 Apps Script 編輯器執行或由設定函式呼叫
 */
function setupGitHubConfig(owner, repo, token, branch, dataPath) {
  const props = PropertiesService.getScriptProperties();
  props.setProperties({
    GH_OWNER: String(owner || '').trim(),
    GH_REPO: String(repo || '').trim(),
    GH_TOKEN: String(token || '').trim(),
    GH_BRANCH: String(branch || DEFAULT_BRANCH).trim(),
    GH_PATH: String(dataPath || DEFAULT_DATA_PATH).trim()
  });
  return { success: true, message: 'GitHub 設定已儲存' };
}

/**
 * 讀取目前 GitHub 設定
 */
function getGitHubConfig() {
  const props = PropertiesService.getScriptProperties();
  return {
    owner: props.getProperty('GH_OWNER') || '',
    repo: props.getProperty('GH_REPO') || '',
    token: props.getProperty('GH_TOKEN') || '',
    branch: props.getProperty('GH_BRANCH') || DEFAULT_BRANCH,
    path: props.getProperty('GH_PATH') || DEFAULT_DATA_PATH
  };
}

/**
 * UTF-8 安全 Base64 編碼 / 解碼（確保繁體中文不亂碼）
 */
function encodeUtf8Base64(str) {
  const bytes = Utilities.newBlob(String(str), 'application/json').getBytes();
  return Utilities.base64Encode(bytes);
}

function decodeUtf8Base64(base64Str) {
  const cleaned = String(base64Str || '').replace(/\s+/g, '');
  const bytes = Utilities.base64Decode(cleaned);
  return Utilities.newBlob(bytes).getDataAsString('UTF-8');
}

/**
 * 從 GitHub 讀取 records.json 與目前的檔案 SHA
 * @returns {{records: Array<Object>, sha: string|null}}
 */
function fetchGitHubRecordsFile() {
  const cfg = getGitHubConfig();
  if (!cfg.owner || !cfg.repo || !cfg.token) {
    throw new Error('尚未完成 GitHub 連線設定（請於 ScriptProperties 設定 GH_OWNER、GH_REPO、GH_TOKEN）');
  }

  const url =
    'https://api.github.com/repos/' +
    encodeURIComponent(cfg.owner) +
    '/' +
    encodeURIComponent(cfg.repo) +
    '/contents/' +
    cfg.path +
    '?ref=' +
    encodeURIComponent(cfg.branch);

  const res = UrlFetchApp.fetch(url, {
    method: 'get',
    muteHttpExceptions: true,
    headers: {
      Authorization: 'Bearer ' + cfg.token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'FitLog-GAS'
    }
  });

  const code = res.getResponseCode();
  if (code === 404) {
    return { records: [], sha: null };
  }
  if (code < 200 || code >= 300) {
    throw new Error('GitHub API 讀取失敗 (HTTP ' + code + '): ' + res.getContentText());
  }

  const body = JSON.parse(res.getContentText());
  const rawJson = decodeUtf8Base64(body.content || '');
  const parsed = rawJson.trim() ? JSON.parse(rawJson) : [];
  return {
    records: Array.isArray(parsed) ? parsed : [],
    sha: body.sha || null
  };
}

/**
 * 將 records 陣列寫回 GitHub records.json
 */
function saveGitHubRecordsFile(records, sha, commitMessage) {
  const cfg = getGitHubConfig();
  if (!cfg.owner || !cfg.repo || !cfg.token) {
    throw new Error('尚未完成 GitHub 連線設定');
  }

  const url =
    'https://api.github.com/repos/' +
    encodeURIComponent(cfg.owner) +
    '/' +
    encodeURIComponent(cfg.repo) +
    '/contents/' +
    cfg.path;

  const jsonContent = JSON.stringify(records, null, 2) + '\n';
  const payload = {
    message: commitMessage || 'chore: update fitness records',
    content: encodeUtf8Base64(jsonContent),
    branch: cfg.branch
  };
  if (sha) {
    payload.sha = sha;
  }

  const res = UrlFetchApp.fetch(url, {
    method: 'put',
    contentType: 'application/json',
    muteHttpExceptions: true,
    payload: JSON.stringify(payload),
    headers: {
      Authorization: 'Bearer ' + cfg.token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'FitLog-GAS'
    }
  });

  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('GitHub API 寫入失敗 (HTTP ' + code + '): ' + res.getContentText());
  }
  return JSON.parse(res.getContentText());
}

/**
 * 正規化日期字串為 YYYY-MM-DD
 */
function formatDateString(value) {
  if (!value) return '';
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  const str = String(value).trim();
  const match = str.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
  if (match) {
    return match[1] + '-' + ('0' + match[2]).slice(-2) + '-' + ('0' + match[3]).slice(-2);
  }
  return str;
}

function toSafeNumber(value) {
  const n = Number(value);
  return isNaN(n) ? 0 : n;
}

function calcVolume(weight, reps, sets) {
  return Math.round(toSafeNumber(weight) * toSafeNumber(reps) * toSafeNumber(sets) * 100) / 100;
}

function generateRecordId() {
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMddHHmmss');
  const rand = Math.floor(1000 + Math.random() * 9000);
  return 'FIT-' + stamp + '-' + rand;
}

/**
 * 讀取所有健身紀錄（從 GitHub）
 */
function getAllRecords() {
  try {
    const file = fetchGitHubRecordsFile();
    return {
      success: true,
      storage: 'github',
      data: file.records
    };
  } catch (err) {
    return { success: false, error: '讀取紀錄失敗：' + err.message };
  }
}

/**
 * 新增一筆健身紀錄（寫入 GitHub）
 */
function addRecord(payload) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);

    const date = formatDateString(payload.date) || formatDateString(new Date());
    const bodyPart = String(payload.bodyPart || '').trim();
    const exercise = String(payload.exercise || '').trim();
    const weight = toSafeNumber(payload.weight);
    const reps = toSafeNumber(payload.reps);
    const sets = toSafeNumber(payload.sets);
    const notes = String(payload.notes || '').trim();

    if (!bodyPart) return { success: false, error: '請選擇訓練部位' };
    if (!exercise) return { success: false, error: '請輸入或選擇運動項目' };

    const file = fetchGitHubRecordsFile();
    const newRecord = {
      id: generateRecordId(),
      date: date,
      bodyPart: bodyPart,
      exercise: exercise,
      weight: weight,
      reps: reps,
      sets: sets,
      volume: calcVolume(weight, reps, sets),
      notes: notes
    };

    const nextRecords = file.records.concat([newRecord]);
    saveGitHubRecordsFile(nextRecords, file.sha, 'feat: 新增紀錄 ' + exercise + ' (' + date + ')');

    return { success: true, data: newRecord };
  } catch (err) {
    return { success: false, error: '新增紀錄失敗：' + err.message };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 修改既有健身紀錄（更新 GitHub）
 */
function updateRecord(payload) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);

    const id = String(payload.id || '').trim();
    if (!id) return { success: false, error: '缺少紀錄 ID，無法修改' };

    const date = formatDateString(payload.date) || formatDateString(new Date());
    const bodyPart = String(payload.bodyPart || '').trim();
    const exercise = String(payload.exercise || '').trim();
    const weight = toSafeNumber(payload.weight);
    const reps = toSafeNumber(payload.reps);
    const sets = toSafeNumber(payload.sets);
    const notes = String(payload.notes || '').trim();

    if (!bodyPart || !exercise) {
      return { success: false, error: '部位與運動項目不可為空' };
    }

    const file = fetchGitHubRecordsFile();
    let found = false;
    const updatedRecord = {
      id: id,
      date: date,
      bodyPart: bodyPart,
      exercise: exercise,
      weight: weight,
      reps: reps,
      sets: sets,
      volume: calcVolume(weight, reps, sets),
      notes: notes
    };

    const nextRecords = file.records.map(function (r) {
      if (String(r.id) === id) {
        found = true;
        return updatedRecord;
      }
      return r;
    });

    if (!found) {
      return { success: false, error: '找不到指定的紀錄（ID: ' + id + '）' };
    }

    saveGitHubRecordsFile(nextRecords, file.sha, 'fix: 修改紀錄 ' + exercise + ' (' + date + ')');
    return { success: true, data: updatedRecord };
  } catch (err) {
    return { success: false, error: '修改紀錄失敗：' + err.message };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 刪除指定 ID 的健身紀錄（更新 GitHub）
 */
function deleteRecord(id) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    const targetId = String(id || '').trim();
    if (!targetId) return { success: false, error: '缺少紀錄 ID，無法刪除' };

    const file = fetchGitHubRecordsFile();
    const nextRecords = file.records.filter(function (r) {
      return String(r.id) !== targetId;
    });

    if (nextRecords.length === file.records.length) {
      return { success: false, error: '找不到指定的紀錄' };
    }

    saveGitHubRecordsFile(nextRecords, file.sha, 'chore: 刪除紀錄 ' + targetId);
    return { success: true, id: targetId };
  } catch (err) {
    return { success: false, error: '刪除紀錄失敗：' + err.message };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 一次將原本 Google 試算表「健身紀錄」的資料遷移合併到 GitHub data/records.json
 */
function migrateSheetToGitHub() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) return { success: false, error: '找不到綁定的試算表' };
  const sheet = ss.getSheetByName(LEGACY_SHEET_NAME);
  if (!sheet || sheet.getLastRow() <= 1) {
    return { success: true, migrated: 0, message: '試算表目前沒有資料需要遷移' };
  }

  const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, 9).getValues();
  const sheetRecords = [];
  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    if (!row[0] && !row[1] && !row[3]) continue;
    const weight = toSafeNumber(row[4]);
    const reps = toSafeNumber(row[5]);
    const sets = toSafeNumber(row[6]);
    const vol = toSafeNumber(row[7]) || calcVolume(weight, reps, sets);
    sheetRecords.push({
      id: String(row[0] || generateRecordId()),
      date: formatDateString(row[1]),
      bodyPart: String(row[2] || ''),
      exercise: String(row[3] || ''),
      weight: weight,
      reps: reps,
      sets: sets,
      volume: vol,
      notes: String(row[8] || '')
    });
  }

  const file = fetchGitHubRecordsFile();
  const existingIds = {};
  file.records.forEach(function (r) {
    existingIds[String(r.id)] = true;
  });

  let addedCount = 0;
  const merged = file.records.slice();
  sheetRecords.forEach(function (r) {
    if (!existingIds[String(r.id)]) {
      merged.push(r);
      addedCount++;
    }
  });

  if (addedCount > 0 || !file.sha) {
    saveGitHubRecordsFile(merged, file.sha, 'chore: 從 Google 試算表遷移 ' + addedCount + ' 筆紀錄');
  }
  return { success: true, migrated: addedCount, total: merged.length };
}
