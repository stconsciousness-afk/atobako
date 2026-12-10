/**
 * あとで箱 → Googleスプレッドシート 同期の受け口
 *
 * このスプレッドシートの「拡張機能 → Apps Script」に、このコードを丸ごと貼り付けて保存し、
 * 「デプロイ → 新しいデプロイ → ウェブアプリ」（実行ユーザー：自分／アクセスできるユーザー：全員）で公開します。
 * 表示された「ウェブアプリのURL」を、あとで箱の 設定 →「Googleスプレッドシートに同期」に貼り付けます。
 *
 * ・あとで箱から届いた一覧で「記事」シートを丸ごと書き換えます（手で書いた内容は上書きされます）。
 * ・最初に届いた合言葉を覚え、それ以外からの書き込みは受け付けません。
 *   スマホを替えたなどで「合言葉が一致しません」と出たら、上の関数選択で resetKey を選んで「実行」してください。
 */

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var body = JSON.parse(e.postData.contents);
    if (!body || !body.key || !body.header || !body.rows) return reply_({ ok: false, error: 'bad request' });

    var props = PropertiesService.getScriptProperties();
    var saved = props.getProperty('KEY');
    if (!saved) props.setProperty('KEY', body.key);
    else if (saved !== body.key) return reply_({ ok: false, error: 'key' });

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var width = body.header.length;

    // 記事シート：見出し＋1行1記事
    var sh = ss.getSheetByName('記事') || ss.insertSheet('記事', 0);
    var rows = [body.header].concat(body.rows.map(function (r) { return fit_(r, width); }));
    sh.clearContents();
    sh.getRange(1, 1, rows.length, width).setValues(rows);
    var extra = sh.getMaxRows() - rows.length;
    if (extra > 50) sh.deleteRows(rows.length + 26, extra - 25);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, width).setFontWeight('bold');
    sh.getRange(2, 1, Math.max(rows.length - 1, 1), width).setVerticalAlignment('top').setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);

    // 説明シート：最終更新や列の見方（Museなどが読むときの手がかり）
    if (body.info && body.info.length) {
      var info = ss.getSheetByName('説明') || ss.insertSheet('説明');
      info.clearContents();
      info.getRange(1, 1, body.info.length, 2).setValues(body.info.map(function (r) { return fit_(r, 2); }));
      info.getRange(1, 1, body.info.length, 1).setFontWeight('bold');
    }

    // 最初からある空のシートは片付ける
    ['シート1', 'Sheet1'].forEach(function (name) {
      var s = ss.getSheetByName(name);
      if (s && s.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s);
    });

    return reply_({ ok: true, rows: body.rows.length });
  } catch (err) {
    return reply_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

// ブラウザでURLを開いたときの確認用
function doGet() {
  return reply_({ ok: true, app: 'atobako-sync' });
}

// 合言葉をリセットする（次に届いた合言葉を新しく覚えます）
function resetKey() {
  PropertiesService.getScriptProperties().deleteProperty('KEY');
}

function fit_(r, n) {
  var a = (r || []).slice(0, n).map(function (v) { return v == null ? '' : String(v); });
  while (a.length < n) a.push('');
  return a;
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
