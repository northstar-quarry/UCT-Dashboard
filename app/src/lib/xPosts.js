// The ONE rule for posts from X (Twitter) inside the iPhone, iPad and Android apps: they are not shown there.
// No post text, no author name or handle, no picture or video from a post, no count of posts for a stock, no
// "Popular on X", no feed, and no request to the server for any of them. A browser and the desktop app are untouched:
// every surface shows what it always did.
//
// WHY. The posts reach us through SocialData (api/services/socialdata.py), an independent service, not X's own API.
// App Store guideline 5.2.2 lets a reviewer ask for written permission for any third-party service whose content an
// app shows. Version 1.0 of the app goes to review without the posts (owner decision, 2026-12-29).
//
// ⛔ THIS IS A PLAIN RULE IN CODE. DO NOT TURN IT INTO A SWITCH. No server setting, no feature flag, no environment
// variable and no account option may turn the posts on inside the app. Apple forbids an app from enabling after review
// something that was hidden from review (guideline 2.3.1), and a website deploy reaches the app with no review at all.
// To show posts in the app: get the permission, change this rule in a new version of the app, and send that version
// through review.
//
// HOW A SURFACE USES IT. Ask showXPosts(). When it says no, draw nothing where the posts were: no empty box, no
// heading with nothing under it, no "nothing yet" line, no skeleton, no menu entry or command that leads nowhere.
// The four posts hooks (hooks/useTweetFeed, useTickerTweets, useBatchTweetCounts, useTapeFeed) ask it themselves, so
// nothing is requested even by a surface that forgets. A feed that mixes posts in with other rows (company news, the
// catalyst feed, the bullish/bearish split) leaves the post rows out and keeps the rest.
//
// tests/test_x_posts_surfaces.py fails by file name when a file reads a posts endpoint or a posts hook without
// importing this module.
//
// The rule itself lives in nativeBridge.js, like lib/unfinished.js and for the same reason (a module of its own became
// a shared chunk on the first-open path). This re-export is the name every surface imports.
export { showXPosts } from './nativeBridge'
