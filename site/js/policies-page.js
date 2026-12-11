// Rights and policies (/policies/). The text is a starting template, not legal advice: read every line, change what is
// not true for you, and replace the [BRACKETED] parts before you publish the site.
export function mount(page) {
  page.view.innerHTML = `
    <h1>Rights and policies</h1>
    <!-- ACTION: this is a starting template, not legal advice. Read every line, change what is not true
         for you, and replace the [BRACKETED] parts before you publish the site. -->

    <h2>Who this is</h2>
    <p>Fabris Poet is the personal poetry site of Fabris Poet. Contact: <a href="mailto:vickyfabris01@gmail.com">vickyfabris01@gmail.com</a>.</p>

    <h2>The poems and recordings</h2>
    <p>Poems, voice recordings and thumbnails on this site are © 2026 Fabris Poet unless a poem says otherwise.
       Please do not copy, re-upload or sell them without written permission. Sharing a link to a poem is welcome.</p>

    <h2>Music</h2>
    <p>[ACTION: say how you have the right to use the background music. For example: "Background music is original, licensed,
       or used with permission from its owners. If you own a track used here and want it removed, contact <a href="mailto:vickyfabris01@gmail.com">vickyfabris01@gmail.com</a>."]</p>

    <h2>Comments and reactions</h2>
    <p>You need an account to listen, watch, react and comment. Please be kind. Comments that are abusive, hateful, spam or
       unlawful will be hidden or deleted, and repeat offenders may be blocked. Comments are public and show the nickname you choose.</p>

    <h2>Accounts and the information we keep</h2>
    <ul>
      <li><strong>Email accounts:</strong> your email address and a securely stored password.</li>
      <li><strong>Google sign-in:</strong> Google shares your name and email address with this site. We use them only to run your account.</li>
      <li><strong>View counts:</strong> when you are signed in and open a poem, we count one view for your account, so each person is counted once. Visitors who are not signed in are not counted. We do not run advertising or sell your information.</li>
      <li><strong>Where you got to:</strong> when you are signed in and play something, we save how far you got and how long you listened, so it can carry on from the same place and so suggestions can improve. It is tied to your account only. You can see your watch history and likes in your profile, and deleting your account removes it all.</li>

    </ul>
    <p>To have your account, comments and reactions deleted, email <a href="mailto:vickyfabris01@gmail.com">vickyfabris01@gmail.com</a>.</p>

    <h2>Where the data is kept</h2>
    <p>Accounts and comments are stored with Supabase. Audio, video and images are stored with Cloudflare. [ACTION: add anything else that applies.]</p>

    <h2>Changes</h2>
    <p>This page may change. The date it was last updated: 10 December 2026.</p>
`;
}
