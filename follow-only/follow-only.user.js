// ==UserScript==
// @name         フォローだけ (X / Instagram)
// @namespace    https://github.com/stconsciousness-afk/atobako
// @version      1.0.1
// @description  XとInstagramのWeb版で、フォローしている人の投稿だけを表示する
// @match        https://x.com/*
// @match        https://twitter.com/*
// @match        https://mobile.x.com/*
// @match        https://www.instagram.com/*
// @run-at       document-start
// @grant        none
// @noframes
// @updateURL    https://raw.githubusercontent.com/stconsciousness-afk/atobako/main/follow-only/follow-only.user.js
// @downloadURL  https://raw.githubusercontent.com/stconsciousness-afk/atobako/main/follow-only/follow-only.user.js
// ==/UserScript==

/*
 * 二段構え。
 *  1. データ層：サイトが受け取ったJSONから、フォロー外の投稿・広告・おすすめを描画前に取り除く
 *  2. 画面層  ：「フォロー中」以外のタイムラインを隠す・切り替える（データ層が効かない環境の保険）
 * 通信の追加や外部送信は一切しない。サイトへのリクエストも書き換えない。
 */
(function () {
  'use strict';

  /* ───────── 設定 ───────── */

  const DEFAULTS = {
    hideReposts: true,   // フォロー中の人がリポストした、フォロー外の人の投稿
    hideQuotes: true,    // 引用ポストの中の、フォロー外の人の投稿
    hideReplies: true,   // ポスト詳細に並ぶ、フォロー外の人の返信
    hideExplore: true,   // 「話題を検索」「発見」「リール」のおすすめ
    hideSearch: true,    // 検索そのもの（結果にフォロー外の投稿が出るため）
  };
  const LABELS = {
    hideReposts: 'フォロー外の投稿のリポストを隠す',
    hideQuotes: '引用されたフォロー外の投稿を隠す（X）',
    hideReplies: 'フォロー外の人の返信を隠す（X）',
    hideExplore: '発見・トレンド・リールのおすすめを隠す',
    hideSearch: '検索を使えなくする',
  };

  /* ───────── データ層（DOMに触らない。node でテストできる） ─────────
   * Firefoxの隔離環境ではページ側のオブジェクトを直接いじるため、
   * 新しいオブジェクトを混ぜず、splice / delete だけで書き換える。
   * ページ側の配列の some / filter などにこちらの関数を渡すと拒否されるので、必ずループで回す。 */

  const isObj = o => !!o && typeof o === 'object';

  /** 配列から条件に合わない要素をその場で取り除き、取り除いた数を返す */
  function retain(arr, keep) {
    let n = 0;
    for (let i = arr.length - 1; i >= 0; i--) if (!keep(arr[i], i)) { arr.splice(i, 1); n++; }
    return n;
  }

  /** opt: 設定 ＋ { selfId: () => string|null } */
  function createFilter(opt) {
    const stats = { hidden: 0, seen: 0 };
    let focalAuthor = null; // 開いているポストの投稿者（続きのページには情報が無いので覚えておく）

    /* ── X ── */

    const xTweet = r => {
      if (!isObj(r)) return null;
      const t = isObj(r.tweet) ? r.tweet : r; // TweetWithVisibilityResults
      return isObj(t.core) ? t : null;
    };
    const xUser = t => t?.core?.user_results?.result || null;
    const xRepost = t => xTweet((t?.legacy?.retweeted_status_result || t?.retweeted_status_result)?.result);
    const xFollows = u => u?.relationship_perspectives?.following === true || u?.legacy?.following === true;
    const xAllowed = u => {
      if (!isObj(u)) return true; // 投稿者が読めないもの（削除済みなど）は判断しない
      return xFollows(u) || (!!u.rest_id && u.rest_id === opt.selfId());
    };
    const xItem = i => i?.itemContent || i?.item?.itemContent || null; // 単独の項目 / モジュール内の項目
    const xItemTweet = i => xTweet(xItem(i)?.tweet_results?.result);
    const xIsCursor = c => c?.entryType === 'TimelineTimelineCursor' || c?.__typename === 'TimelineTimelineCursor' ||
      xItem(c)?.itemType === 'TimelineTimelineCursor';
    const xIsAd = i => !!(xItem(i)?.promotedMetadata || i?.promotedMetadata);
    const X_JUNK = /^(promoted-|promotedTweet|who-to-follow|who-to-subscribe|tweetdetailrelatedtweets|community-to-join|pinned-tweets-recommend)/i;

    /** フォロー外だと確かに言えるか。フォロー情報が付いていないデータでは言い切らない */
    const xStranger = u => isObj(u) && !xAllowed(u) &&
      (isObj(u.relationship_perspectives) || (isObj(u.legacy) && 'following' in u.legacy));

    function xStripQuote(t) {
      if (!opt.hideQuotes || !t) return;
      for (const p of [t, xRepost(t)]) {
        const q = xTweet(p?.quoted_status_result?.result);
        if (!q || !xStranger(xUser(q))) continue;
        delete p.quoted_status_result;
        if (isObj(p.legacy)) { // 「引用あり」の印も消して、空の引用枠を出さない
          p.legacy.is_quote_status = false;
          delete p.legacy.quoted_status_id_str;
          delete p.legacy.quoted_status_permalink;
        }
        stats.hidden++;
      }
    }
    const xBadRepost = t => opt.hideReposts && xStranger(xUser(xRepost(t))) && xUser(t)?.rest_id !== opt.selfId();

    function xHomeTweetOk(t) {
      if (!xAllowed(xUser(t))) return false;
      if (xBadRepost(t)) return false;
      xStripQuote(t);
      return true;
    }

    /** プロフィールなど自分で開いた画面：本人の投稿は見せ、リポストと引用元だけ同じ基準で外す */
    function xOther(entries) {
      const ok = i => { const t = xItemTweet(i); if (t && xBadRepost(t)) return false; xStripQuote(t); return true; };
      stats.hidden += retain(entries, e => {
        const items = e?.content?.items;
        if (!Array.isArray(items) || !items.length) return ok(e?.content);
        stats.hidden += retain(items, ok);
        return items.length > 0;
      });
    }

    /** 広告・おすすめユーザーは、どの画面のタイムラインからも外す */
    function xCommon(entries) {
      stats.hidden += retain(entries, e => {
        if (X_JUNK.test(e?.entryId || '') || xIsAd(e?.content)) return false;
        const items = e?.content?.items;
        if (Array.isArray(items) && items.length) {
          stats.hidden += retain(items, i => !xIsAd(i));
          return items.length > 0;
        }
        return true;
      });
    }

    function xHome(entries) {
      const tweets = [];
      for (const e of entries) {
        const c = e?.content;
        for (const i of (Array.isArray(c?.items) ? c.items : [c])) { const t = xItemTweet(i); if (t) tweets.push(t); }
      }
      // フォロー中の人が1人も見つからない＝Xがデータの形を変えた可能性。全部消してしまわないよう画面層に任せる
      if (!tweets.some(t => xFollows(xUser(t)))) return;
      stats.hidden += retain(entries, e => {
        const c = e?.content;
        if (xIsCursor(c)) return true;
        if (Array.isArray(c?.items)) { // 会話：フォロー外の親ポストだけ外して返信は残す
          stats.hidden += retain(c.items, i => { const t = xItemTweet(i); return !!t && xHomeTweetOk(t); });
          return c.items.length > 0;
        }
        const t = xItemTweet(c);
        return !!t && xHomeTweetOk(t);
      });
    }

    function xReplyOk(i) {
      const t = xItemTweet(i);
      if (!t) return true;
      const u = xUser(t);
      return !xStranger(u) || u.rest_id === focalAuthor; // 開いたポストの本人が続けて書いた分は残す
    }
    function xReplyItems(items) {
      stats.hidden += retain(items, xReplyOk);
      for (const i of items) if (xItemTweet(i)) return true;
      return false; // 「さらに表示」だけ残っても意味がない
    }

    function xDetail(instructions) {
      // 単独の tweet- は「親ポスト…開いたポスト」の順。最後のものが開いたポスト
      for (const ins of instructions) for (const e of ins?.entries || []) {
        for (const i of (Array.isArray(e?.content?.items) ? e.content.items : [e?.content])) xStripQuote(xItemTweet(i));
        if (/^tweet-/.test(e?.entryId || '')) focalAuthor = xUser(xItemTweet(e.content))?.rest_id || focalAuthor;
      }
      if (!opt.hideReplies || (focalAuthor && focalAuthor === opt.selfId())) return; // 自分のポストへの返信は全部見せる
      for (const ins of instructions) {
        if (Array.isArray(ins?.entries)) {
          retain(ins.entries, e => !Array.isArray(e?.content?.items) ||
            !/^conversationthread-/.test(e.entryId || '') || xReplyItems(e.content.items));
        }
        if (Array.isArray(ins?.moduleItems)) stats.hidden += retain(ins.moduleItems, xReplyOk);
      }
    }

    function walkX(o, key, depth) {
      if (!isObj(o) || depth > 12) return;
      if (Array.isArray(o.instructions)) {
        stats.seen++;
        for (const ins of o.instructions) if (Array.isArray(ins?.entries)) xCommon(ins.entries);
        if (key === 'home_timeline_urt') {
          for (const ins of o.instructions) if (Array.isArray(ins?.entries)) xHome(ins.entries);
        } else if (/^threaded_conversation/.test(key)) xDetail(o.instructions);
        else for (const ins of o.instructions) {
          if (Array.isArray(ins?.entries)) xOther(ins.entries);
          xStripQuote(xItemTweet(ins?.entry?.content)); // 固定ポスト
        }
        return;
      }
      if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) walkX(o[i], key, depth + 1); return; }
      for (const k of Object.keys(o)) walkX(o[k], k, depth + 1);
    }

    /* ── Instagram ── */

    const IG_FEED = 'xdt_api__v1__feed__timeline__connection';
    const IG_REELS = /^xdt_api__v1__clips__home__connection/;
    const IG_STORY_ADS = 'xdt_injected_story_units';

    function igMediaOk(m) {
      if (!isObj(m)) return true;
      if (m.ad_id || m.is_sponsored === true || m.product_type === 'ad') return false;
      if (!opt.hideReposts) return true;
      // 「フォローしていない」と明記されているときだけ外す（共同投稿は1人でもフォロー中か不明なら残す）
      const people = [m.user].concat(Array.isArray(m.coauthor_producers) ? Array.from(m.coauthor_producers) : []);
      return people.some(u => !isObj(u) || u.friendship_status?.following !== false ||
        String(u.pk || u.id || '') === opt.selfId());
    }
    function igNodeOk(n) {
      if (!isObj(n)) return true;
      if (n.ad || n.explore_story || n.suggested_users) return false;
      return igMediaOk(n.media);
    }

    function walkIG(o, depth) {
      if (!isObj(o) || depth > 40) return;
      if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) walkIG(o[i], depth + 1); return; }
      for (const k of Object.keys(o)) {
        const v = o[k];
        if (!isObj(v)) continue;
        if (k === IG_FEED && Array.isArray(v.edges)) {
          stats.seen++;
          stats.hidden += retain(v.edges, e => igNodeOk(e?.node));
        } else if (IG_REELS.test(k) && Array.isArray(v.edges)) {
          stats.seen++;
          if (opt.hideExplore) stats.hidden += retain(v.edges, e => {
            const n = e?.node;
            return !n?.ad && (n?.media || n)?.user?.friendship_status?.following === true;
          });
        } else if (k === IG_STORY_ADS && Array.isArray(v.ad_media_items)) {
          stats.hidden += retain(v.ad_media_items, () => false);
        } else walkIG(v, depth + 1);
      }
    }

    const MARK = {
      x: /"instructions"\s*:/,
      ig: /xdt_api__v1__feed__timeline__connection|xdt_api__v1__clips__home__connection|xdt_injected_story_units/,
    };
    return {
      stats,
      wants: (site, text) => MARK[site].test(text),
      apply(site, data) {
        try { if (site === 'x') walkX(data, '', 0); else walkIG(data, 0); } catch (e) { stats.error = String(e); }
        return data;
      },
    };
  }

  if (typeof module === 'object' && module.exports) { module.exports = { createFilter, DEFAULTS }; return; }

  /* ───────── ここからブラウザ ───────── */

  if (window.top !== window) return; // 埋め込み枠の中では動かさない（Androidアプリ版は全フレームに読み込まれる）

  const site = /instagram\.com$/.test(location.hostname) ? 'ig' : 'x';
  if (document.documentElement?.hasAttribute('data-fo')) return; // 拡張機能とスクリプトの二重起動を防ぐ

  const KEY = 'follow-only:settings';
  const settings = Object.assign({}, DEFAULTS);
  try { Object.assign(settings, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) { /* 既定値で動かす */ }

  const cookie = name => decodeURIComponent((document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)')) || [])[1] || '');
  const selfId = () => (site === 'x' ? cookie('twid').replace(/^u=/, '') : cookie('ds_user_id')) || null;
  const filter = createFilter(Object.assign({ selfId }, settings));

  /* ── データ層をページに取り付ける ── */

  (function hook() {
    // ユーザースクリプトがCSPで隔離環境に回された場合、Firefoxでは exportFunction でページ側に渡せる
    const base = typeof unsafeWindow === 'object' && unsafeWindow ? unsafeWindow : window;
    const win = base.wrappedJSObject || base;
    const toPage = typeof exportFunction === 'function' ? f => exportFunction(f, win) : f => f;
    const waive = o => (isObj(o) && o.wrappedJSObject) || o;
    try {
      const parse = win.JSON.parse;
      win.JSON.parse = toPage(function (text, reviver) {
        const out = reviver === undefined ? parse(text) : parse(text, reviver);
        if (isObj(out) && typeof text === 'string' && filter.wants(site, text)) filter.apply(site, waive(out));
        return out;
      });

      const json = win.Response.prototype.json;
      win.Response.prototype.json = toPage(function () {
        return waive(Reflect.apply(json, this, [])).then(toPage(v => { filter.apply(site, waive(v)); return v; }));
      });

      const proto = win.XMLHttpRequest.prototype;
      const get = proto.__lookupGetter__('response');
      const done = new WeakSet();
      proto.__defineGetter__('response', toPage(function () {
        const v = Reflect.apply(get, this, []);
        if (this.responseType === 'json' && isObj(v)) {
          const w = waive(v);
          if (!done.has(w)) { done.add(w); filter.apply(site, w); }
        }
        return v;
      }));
    } catch (e) { filter.stats.error = String(e); }
  })();

  /* ── 画面層：見た目 ── */

  const root = document.documentElement;
  const CSS = {
    x: `
      html[data-fo-guard] [data-testid="primaryColumn"] [data-testid="cellInnerDiv"],
      html[data-fo-guard] [data-testid="primaryColumn"] [data-testid="tweet"],
      html[data-fo-explore][data-fo-page="explore"] [data-testid="primaryColumn"] [data-testid="cellInnerDiv"],
      html[data-fo-explore][data-fo-page="explore"] [data-testid="primaryColumn"] [data-testid="trend"],
      html[data-fo-explore][data-fo-page="explore"] [data-testid="primaryColumn"] [role="tablist"],
      html[data-fo-page="blocked"] [data-testid="primaryColumn"],
      html:is([data-fo-explore], [data-fo-search]) [data-testid="sidebarColumn"] {
        visibility: hidden !important; pointer-events: none !important;
      }
      html:not([data-fo-search]) [data-testid="sidebarColumn"] form[role="search"],
      html:not([data-fo-search]) [data-testid="sidebarColumn"] [role="listbox"] {
        visibility: visible !important; pointer-events: auto !important;
      }
      html[data-fo-search] [data-testid="AppTabBar_Explore_Link"], html[data-fo-search] a[href="/explore"],
      [data-fo-hide], [data-testid="cellInnerDiv"]:has([data-testid="placementTracking"] article) {
        display: none !important;
      }`,
    ig: `
      html[data-fo-guard] main article, html[data-fo-page="blocked"] main { visibility: hidden !important; pointer-events: none !important; }
      html[data-fo-search] a[href="/explore/"], html[data-fo-search] :is(a, [role="button"]):has(> * svg:is([aria-label="検索"], [aria-label="Search"])),
      html[data-fo-explore] a[href="/reels/"], html[data-fo-explore][data-fo-page="explore"] main :is(a[href*="/p/"], a[href*="/reel/"]) {
        display: none !important;
      }
      [data-fo-hide] { display: none !important; }`,
  }[site];
  const UI_CSS = `
    #fo-btn { position: fixed; left: 8px; bottom: calc(64px + env(safe-area-inset-bottom)); z-index: 2147483000; width: 32px; height: 32px;
      padding: 0; border: 0; border-radius: 50%; background: #3a3a44; color: #fff; font: 600 13px/32px system-ui, sans-serif; opacity: .45; cursor: pointer; }
    #fo-btn:hover, #fo-btn:focus-visible, #fo-btn[aria-expanded="true"] { opacity: 1; }
    #fo-panel, #fo-note { position: fixed; z-index: 2147483000; box-sizing: border-box; background: #fff; color: #16161a; border: 1px solid #d5d5dc;
      border-radius: 12px; padding: 14px 16px; font: 14px/1.6 system-ui, sans-serif; box-shadow: 0 6px 24px rgba(0,0,0,.2); }
    #fo-panel { left: 8px; bottom: calc(104px + env(safe-area-inset-bottom)); width: min(320px, calc(100vw - 16px)); }
    #fo-note { left: 50%; top: 35%; transform: translateX(-50%); width: min(340px, calc(100vw - 32px)); }
    #fo-panel label { display: flex; gap: 8px; align-items: flex-start; padding: 6px 0; cursor: pointer; }
    #fo-panel input { margin: 4px 0 0; flex: none; }
    #fo-panel p, #fo-note p { margin: 0 0 8px; }
    #fo-panel small { display: block; margin-top: 8px; color: #5c5c66; font-size: 12px; }
    #fo-note button { padding: 8px 12px; border: 1px solid #b9b9c4; border-radius: 8px; background: #fff; color: #16161a; font: inherit; cursor: pointer; }
    @media (prefers-color-scheme: dark) {
      #fo-panel, #fo-note, #fo-note button { background: #202027; color: #f1f1f4; border-color: #45454f; }
      #fo-panel small { color: #b0b0bb; }
    }`;

  const el = (tag, props, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...kids);
    return n;
  };
  const flag = (name, on) => { if (root.hasAttribute(name) !== !!on) { if (on) root.setAttribute(name, ''); else root.removeAttribute(name); } };

  root.setAttribute('data-fo', '');
  flag('data-fo-explore', settings.hideExplore);
  flag('data-fo-search', settings.hideSearch);
  (document.head || root).append(el('style', { id: 'fo-style', textContent: CSS + UI_CSS }));

  /* ── 画面層：ページごとの動き ── */

  let guardSince = 0, released = false, lastClick = 0;
  let leaving = false; // 別ページへ移動中。二重に移動しない

  function guard(on, message) {
    if (!on) guardSince = 0;
    else if (!guardSince) guardSince = Date.now();
    flag('data-fo-guard', on && !released);
    const note = document.getElementById('fo-note');
    const late = on && !released && Date.now() - guardSince > 12000;
    if (!late) { note?.remove(); return; }
    if (note || !document.body) return;
    const b = el('button', { type: 'button', textContent: '今回だけそのまま表示' });
    b.addEventListener('click', () => { released = true; tick(); });
    document.body.append(el('div', { id: 'fo-note' }, el('p', { textContent: message }), b));
  }

  const isForYou = t => /^(おすすめ|For you)$/i.test(t.textContent.trim());
  const isFollowing = t => /^(フォロー中|Following)$/i.test(t.textContent.trim());

  const X_DISCOVER = /^\/(explore|search|search-advanced|hashtag|i\/(trending|trends|connect_people|events))(\/|$)/;

  function tickX() {
    if (leaving) return;
    const path = location.pathname;
    const page = path === '/home' ? 'home'
      : settings.hideSearch && X_DISCOVER.test(path) ? 'blocked'
      : /^\/explore(\/|$)/.test(path) ? 'explore' : 'other';
    if (root.getAttribute('data-fo-page') !== page) root.setAttribute('data-fo-page', page);
    if (page === 'blocked') { leaving = true; location.replace('/home'); return; }
    if (page !== 'home') { released = false; return guard(false); }

    let tabs = [], following = null, forYou = null;
    for (const list of document.querySelectorAll('[role="tablist"]')) {
      tabs = Array.from(list.querySelectorAll('[role="tab"]'));
      following = tabs.find(isFollowing) || null;
      forYou = tabs.find(isForYou) || null;
      if (following || forYou) break;
    }
    // 日本語・英語以外の表示では、並び順（1番目おすすめ・2番目フォロー中）で判断する
    if (!following && !forYou && tabs.length >= 2) { forYou = tabs[0]; following = tabs[1]; }
    else if (!following && forYou) following = tabs[tabs.indexOf(forYou) + 1] || null;

    const selected = tabs.find(t => t.getAttribute('aria-selected') === 'true');
    const ok = !!following && !!selected && selected !== forYou; // 自分で固定したリストのタブは許す
    if (forYou && following && !forYou.hasAttribute('data-fo-hide')) forYou.setAttribute('data-fo-hide', '');
    guard(!ok, '「フォロー中」タブが見つからないため、タイムラインを隠しています。Xの画面が変わった可能性があります。');
    // 選択済みのタブを押すと並べ替えメニューが開くので、未選択のときだけ押す
    if (!ok && following && !released && Date.now() - lastClick > 1000) { lastClick = Date.now(); following.click(); }
  }

  const IG_HOME = '/?variant=following';
  function goFollowing() {
    // Instagram側に戻され続けたときの無限ループ防止：15秒に3回まで
    let log = [];
    try { log = JSON.parse(sessionStorage.getItem('follow-only:redirects') || '[]').filter(t => Date.now() - t < 15000); } catch (e) { /* 空で続ける */ }
    if (log.length >= 3) return false;
    try { sessionStorage.setItem('follow-only:redirects', JSON.stringify(log.concat(Date.now()))); } catch (e) { return false; }
    location.replace(IG_HOME);
    return true;
  }

  const IG_LABEL = /^(広告|おすすめ|おすすめの投稿|あなたへのおすすめ|Sponsored|Suggested for you|Suggested posts)$/i;
  const checked = new WeakMap();

  function tickIG() {
    if (leaving) return;
    const path = location.pathname;
    const blocked = (settings.hideExplore && /^\/reels\/?$/.test(path)) || (settings.hideSearch && /^\/explore(\/|$)/.test(path));
    const page = blocked ? 'blocked' : path === '/' ? 'home' : /^\/explore\/?$/.test(path) ? 'explore' : 'other';
    if (root.getAttribute('data-fo-page') !== page) root.setAttribute('data-fo-page', page);
    if (blocked) { leaving = goFollowing(); return; }
    if (page !== 'home') { released = false; return guard(false); }

    const ok = new URLSearchParams(location.search).get('variant') === 'following';
    if (!ok && !released && !guardSince) leaving = goFollowing();
    guard(!ok, '「フォロー中」フィードに切り替えられないため、投稿を隠しています。Instagramの画面が変わった可能性があります。');

    for (const a of document.querySelectorAll('main article')) {
      const size = a.getElementsByTagName('*').length;
      if (checked.get(a) === size) continue; // 中身が変わったときだけ見直す
      checked.set(a, size);
      const bad = Array.from(a.querySelectorAll('span, a, div')).some(n => !n.childElementCount && IG_LABEL.test(n.textContent.trim()));
      if (bad) a.setAttribute('data-fo-hide', ''); else a.removeAttribute('data-fo-hide');
    }
    // おすすめユーザー欄：「すべて見る」リンクから、投稿を含まない一番大きな枠までさかのぼって隠す
    const see = settings.hideExplore && document.querySelector('main a[href^="/explore/people"]:not([data-fo-hide] *)');
    if (see && document.querySelector('main article')) {
      let box = see;
      while (box.parentElement && !box.parentElement.matches('main') && !box.parentElement.querySelector('article')) box = box.parentElement;
      box.setAttribute('data-fo-hide', '');
    }
  }

  if (site === 'ig') {
    // ホームボタン・ロゴは通常フィードへ飛ぶので、フォロー中フィードへ差し替える
    document.addEventListener('click', e => {
      if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
      if (!e.target.closest?.('a[href="/"], a[href="/?variant=home"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      location.assign(IG_HOME);
    }, true);
  }

  /* ── 設定ボタン ── */

  function mountButton() {
    if (!document.body || document.getElementById('fo-btn')) return;
    const btn = el('button', { id: 'fo-btn', type: 'button', textContent: 'F', title: 'フォローだけ：設定' });
    btn.setAttribute('aria-label', 'フォローだけ：設定');
    btn.setAttribute('aria-expanded', 'false');
    btn.addEventListener('click', () => {
      const open = document.getElementById('fo-panel');
      btn.setAttribute('aria-expanded', String(!open));
      if (open) { open.remove(); return; }
      const s = filter.stats;
      const rows = Object.keys(LABELS).map(k => {
        const box = el('input', { type: 'checkbox', checked: settings[k] });
        box.addEventListener('change', () => {
          settings[k] = box.checked;
          localStorage.setItem(KEY, JSON.stringify(settings));
          location.reload();
        });
        return el('label', {}, box, el('span', { textContent: LABELS[k] }));
      });
      const state = s.error ? 'エラー（' + s.error + '）' : s.seen ? '動作中' : 'まだ投稿データを検出していません';
      document.body.append(el('div', { id: 'fo-panel' }, ...rows,
        el('small', { textContent: `取り除いた項目：${s.hidden}件／データの選別：${state}` })));
    });
    document.body.append(btn);
  }

  function tick() {
    if (site === 'x') tickX(); else tickIG();
    mountButton();
  }
  new MutationObserver(tick).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
  window.addEventListener('popstate', tick);
  setInterval(tick, 1000); // 待ち時間の判定と、DOM変化を伴わない画面遷移の保険
  tick();
})();
