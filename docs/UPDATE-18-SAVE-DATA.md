# Update 18: Save data by listening

- The theme control is only in the footer (home, about, policies). It is gone from the account menu.
- The Listen / Watch switch is gone from the item page. A single setting, **Save data by listening**, replaces it.
  - Off (default): items play as video. On: items play as audio.
  - Switch in the account menu; switch and explanation on the profile page.
  - Kept on the account (`user_metadata.save_data`). Visitors count as off.
  - An item with only one file plays that file.
- Home chips: Audio and Video are gone; the seven most used tags show instead of five.
- No database migration and no Worker change. Deploy the site only.
- The old `fp.mode` choice in the browser is no longer read.
- Cards no longer show audio and video icons; just the length, plus the YouTube mark when there is a link.
- Search ignores the words "audio" and "video" (a tag with that name would still match).
- Delete the leftovers of the old multi-page site. Unzipping cannot remove them:
  `git rm -r site/poem site/search site/profile site/policies site/js/shell.js site/js/poem.js.bak`
