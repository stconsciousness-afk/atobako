// 実行: node --test follow-only/
const test = require('node:test');
const assert = require('node:assert');
const { createFilter, DEFAULTS } = require('./follow-only.user.js');

const make = (o = {}) => createFilter({ ...DEFAULTS, selfId: () => 'me', ...o });
const user = (id, following) => ({ rest_id: id, relationship_perspectives: { following } });
const tweet = (id, u, extra = {}) => ({ rest_id: id, core: { user_results: { result: u } }, legacy: { full_text: id, ...extra.legacy }, ...extra.top });
const item = (t, more) => ({ itemContent: { itemType: 'TimelineTweet', tweet_results: { result: t }, ...more } });
const entry = (id, content) => ({ entryId: id, content: { entryType: 'TimelineTimelineItem', ...content } });
const mod = (id, ts) => ({ entryId: id, content: { entryType: 'TimelineTimelineModule', items: ts.map(t => ({ item: item(t) })) } });
const cursor = { entryId: 'cursor-bottom-1', content: { entryType: 'TimelineTimelineCursor', value: 'x' } };
const wrap = (key, entries) => ({ data: { h: { [key]: { instructions: [{ type: 'TimelineAddEntries', entries }] } } } });
const run = (f, key, entries) => { const d = wrap(key, entries); f.apply('x', d); return d.data.h[key].instructions[0].entries; };
const ids = es => es.map(e => e.entryId);
const HOME = 'home_timeline_urt', DETAIL = 'threaded_conversation_with_injections_v2';

const A = user('a', true), B = user('b', true), S = user('s', false), ME = user('me', false);
const repost = (by, of) => tweet('rt', by, { legacy: { retweeted_status_result: { result: of } } });
const quote = (by, of) => tweet('qt', by, { legacy: { is_quote_status: true }, top: { quoted_status_result: { result: of } } });

test('X ホーム：フォロー中と自分だけ残し、広告・おすすめ・他人を外す', () => {
  const out = run(make(), HOME, [
    entry('tweet-1', item(tweet('1', A))), entry('tweet-2', item(tweet('2', S))), entry('tweet-3', item(tweet('3', ME))),
    entry('promoted-tweet-4', item(tweet('4', A), { promotedMetadata: {} })), mod('who-to-follow-5', []), entry('messageprompt-6', {}), cursor,
  ]);
  assert.deepEqual(ids(out), ['tweet-1', 'tweet-3', 'cursor-bottom-1']);
});

test('X ホーム：リポストは元の投稿者で判断する', () => {
  const es = () => [entry('tweet-1', item(repost(A, tweet('x', S)))), entry('tweet-2', item(repost(A, tweet('y', B)))),
    entry('tweet-3', item(repost(A, { __typename: 'TweetWithVisibilityResults', tweet: tweet('z', S) })))];
  assert.deepEqual(ids(run(make(), HOME, es())), ['tweet-2']);
  assert.equal(run(make({ hideReposts: false }), HOME, es()).length, 3);
});

test('X：引用元は枠だけ外し、本人のコメントは残す', () => {
  for (const key of [HOME, 'timeline', DETAIL]) {
    const [e1, e2] = run(make(), key, [entry('tweet-1', item(quote(A, tweet('x', S)))), entry('tweet-2', item(quote(A, tweet('y', B))))]);
    const [q1, q2] = [e1, e2].map(e => e.content.itemContent.tweet_results.result);
    assert.equal('quoted_status_result' in q1, false, key);
    assert.equal(q1.legacy.is_quote_status, false);
    assert.equal('quoted_status_result' in q2, true, key);
  }
});

test('X ホーム：会話はフォロー外の親だけ外す', () => {
  const [e] = run(make(), HOME, [mod('home-conversation-1', [tweet('p', S), tweet('r', A)])]);
  assert.deepEqual(e.content.items.map(i => i.item.itemContent.tweet_results.result.rest_id), ['r']);
});

test('X ホーム：フォロー情報が読めなくなっても全消しにしない', () => {
  const odd = id => ({ rest_id: id });
  assert.equal(run(make(), HOME, [entry('tweet-1', item(tweet('1', odd('a')))), entry('tweet-2', item(tweet('2', odd('b'))))]).length, 2);
});

test('X 詳細：開いたポストと投稿者の続き・フォロー中の返信だけ残す', () => {
  const es = () => [entry('tweet-0', item(tweet('0', A))), entry('tweet-1', item(tweet('1', S))),
    mod('conversationthread-2', [tweet('2', S)]), mod('conversationthread-3', [tweet('3', user('t', false))]),
    mod('conversationthread-4', [tweet('4', B), tweet('5', user('t', false))]), mod('tweetdetailrelatedtweets-6', [tweet('6', A)]), cursor];
  const f = make();
  assert.deepEqual(ids(run(f, DETAIL, es())), ['tweet-0', 'tweet-1', 'conversationthread-2', 'conversationthread-4', 'cursor-bottom-1']);
  // 続きのページには開いたポストが無い
  assert.deepEqual(ids(run(f, DETAIL, [mod('conversationthread-7', [tweet('7', S)]), mod('conversationthread-8', [tweet('8', user('t', false))])])), ['conversationthread-7']);
  assert.equal(run(make({ hideReplies: false }), DETAIL, es()).length, 6);
});

test('X 詳細：自分のポストへの返信は全部残す', () => {
  assert.equal(run(make(), DETAIL, [entry('tweet-1', item(tweet('1', ME))), mod('conversationthread-2', [tweet('2', S)])]).length, 2);
});

test('X プロフィール：本人の投稿は残し、他人のリポストは外す。自分のリポストは残す', () => {
  assert.deepEqual(ids(run(make(), 'timeline', [entry('tweet-1', item(tweet('1', S))), entry('tweet-2', item(repost(A, tweet('x', S)))),
    entry('tweet-3', item(repost(ME, tweet('x', S)))), entry('user-4', { itemContent: { itemType: 'TimelineUser' } })])), ['tweet-1', 'tweet-3', 'user-4']);
});

test('Instagram：広告・おすすめ・フォロー外を外す', () => {
  const m = (id, following, more) => ({ node: { media: { id, user: { pk: id, friendship_status: { following } }, ...more } } });
  const feed = { require: [[{ __bbox: { data: { xdt_api__v1__feed__timeline__connection: { edges: [
    m('ok', true), m('stranger', false), m('me', false), m('collab', false, { coauthor_producers: [{ friendship_status: { following: true } }] }),
    { node: { media: { id: 'nouser', user: {} } } }, { node: { ad: {} } }, { node: { explore_story: {} } }, { node: { suggested_users: {} } },
  ] }, xdt_injected_story_units: { ad_media_items: [1, 2] } } } }]] };
  const f = make();
  assert.ok(f.wants('ig', JSON.stringify(feed)));
  f.apply('ig', feed);
  const d = feed.require[0][0].__bbox.data;
  assert.deepEqual(d.xdt_api__v1__feed__timeline__connection.edges.map(e => e.node.media.id), ['ok', 'me', 'collab', 'nouser']);
  assert.equal(d.xdt_injected_story_units.ad_media_items.length, 0);
});

test('関係のないデータには触らない', () => {
  const d = { a: [1, { b: 2 }], c: null }, before = JSON.stringify(d);
  make().apply('x', d); make().apply('ig', d);
  assert.equal(JSON.stringify(d), before);
});
