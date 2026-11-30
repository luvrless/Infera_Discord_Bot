/**
 * Release notes. Add a new entry at the TOP for every bot/dashboard update.
 * Set `major: true` only for big updates; only those are announced.
 *
 * When the bot starts, it publishes the newest entry as a platform
 * notification (once per `version`) and DMs it to every server owner who has
 * update DMs enabled. Notifications always appear on infera.wtf/dashboard/notifications.
 */
export interface ReleaseNote {
  /** Unique, never reused. One notification is created per version. */
  version: string;
  /** ISO date of the release. */
  date: string;
  title: string;
  summary: string;
  features?: string[];
  fixes?: string[];
  system?: string[];
  /** Planned or actual downtime, if any. */
  downtime?: string;
  /**
   * Only major releases are announced (dashboard notification + owner DM).
   * Small fixes and tweaks ship silently.
   */
  major?: boolean;
}

export const RELEASES: ReleaseNote[] = [
  {
    version: "2026.11.30-3",
    date: "2026-11-30",
    title: "Better member lookups",
    summary: "INFERA finds members much more reliably and shows more in userinfo.",
    fixes: [
      "Members are found by mention, ID, username, display name, nickname or a part of it, also when they aren't cached.",
      "userinfo works for anyone (also people outside the server) and shows badges, banner, account age, join position, highest role, key permissions, boosts, timeouts, voice, level, cases and warnings.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.30-2",
    date: "2026-11-30",
    title: "Music is here",
    summary: "INFERA joins your voice channel and plays music, controlled from a live DJ panel.",
    features: [
      "Play songs and playlists from YouTube, Spotify, SoundCloud, Last.fm and more, or just type a song name.",
      "Live DJ panel with a progress bar: pause, skip, previous, stop, loop, shuffle, volume, queue and Add song.",
      "Save songs with ❤️ and play your saved songs any time.",
      "Only DJ roles can control the music (Dashboard → settings), admins always can.",
      "Commands: play, pause, resume, skip, stop, queue, np, loop, vol, join, leave, dj, savesong, savedsongs.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.30-1",
    date: "2026-11-30",
    title: "INFERA Ultra and Premium codes",
    summary: "A new Ultra plan, redeemable codes and a fresh monochrome look.",
    features: [
      "INFERA Ultra: a one-time €9.99 plan with Premium on every server you own, maximum limits, priority support and an Ultra badge.",
      "Premium owners can upgrade to Ultra.",
      "Redeem Premium or Ultra codes under Dashboard → Premium.",
      "New monochrome design across the website and dashboard.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-25",
    date: "2026-11-29",
    title: "Appeal panels stay in sync",
    summary: "Appeal messages in your appeals channel now always show the current decision.",
    features: ["Appeal review messages are now panels with the member, reason, answers and decision."],
    fixes: [
      "Deciding an appeal on the dashboard now updates its Discord message: the buttons are disabled and it says the case has been solved.",
      "The member in appeal messages now shows their name instead of @unknown-user.",
      "Existing appeal messages were updated to the new panel.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-24",
    date: "2026-11-29",
    title: "Live giveaways",
    summary: "Giveaways end on time and their panels update live.",
    features: [
      "Giveaway panels show a live countdown and an entry counter that updates as people join.",
      "When a giveaway ends, the panel turns into a results panel, winners are pinged and get a DM.",
      "New options: description, image, bonus entries for a role, minimum account age, minimum days in the server, a winner role and a ping role.",
      "Members can leave a giveaway and everyone can see the participant list.",
    ],
    fixes: ["Giveaways now end automatically when their time is up instead of showing an old countdown."],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-23",
    date: "2026-11-29",
    title: "Short commands and a cleaner snipe",
    summary: "Popular prefix commands got short versions, and snipe shows just the message.",
    features: [
      "Short prefix versions with your server's prefix: s (snipe), es (editsnipe), b (ban), k (kick), to (timeout), w (warn), p (purge), r (rank), d (daily), t (ticket) and more.",
      "Snipe and editsnipe show only the message, with the author on top.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-22",
    date: "2026-11-29",
    title: "Flood protection",
    summary: "A new AutoMod rule against mass message spam.",
    features: [
      "Flood protection stops members who send too many messages in a few seconds, even spread over several channels, or repeat the same message.",
      "INFERA deletes the whole burst, then times out, warns, kicks or bans the member, depending on your setting.",
      "Set the limits, excluded roles and channels and an alert channel under Dashboard → AutoMod.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-21",
    date: "2026-11-29",
    title: "Appeal right from your DMs",
    summary: "Punished members get a clear DM panel and can appeal without leaving Discord.",
    features: [
      "Bans, temporary bans, kicks, softbans, timeouts and warnings now send a DM panel with the server, reason and end time.",
      "When the server accepts appeals, the DM has an 'Appeal here' button that opens the appeal questions as a form right in Discord, plus a link to the website.",
      "Ban, kick and softban DMs are sent before the action, so they arrive even though the member leaves the server.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-20",
    date: "2026-11-29",
    title: "AutoMod now runs on Discord's native AutoMod",
    summary: "INFERA's filters are now real Discord AutoMod rules: messages are blocked before anyone sees them.",
    features: [
      "Blocked words, anti-link, anti-invite, Discord's word filters, spam filter, mention spam and a name filter, each as a native Discord AutoMod rule.",
      "Per rule: excluded roles and channels, allowed words/domains/invites, block with a custom message, alert channel and timeouts.",
      "Your existing filters move to Discord AutoMod automatically (INFERA needs the Manage Server permission).",
      "The badword, antilink, antiinvite and antimention commands edit the Discord AutoMod rules.",
      "See and pause other AutoMod rules of your server from the dashboard.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-19",
    date: "2026-11-29",
    title: "More verification panel options",
    summary: "Edit the instructions and account-age lines and use buttons without emojis.",
    features: [
      "The instructions line and the account-age line on the verification panel are editable ({days} shows the number of days).",
      "The verify button can be text-only, and the 'Why verify?' emoji can be changed or removed.",
    ],
    fixes: ["The panel footer is always the INFERA footer."],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-18",
    date: "2026-11-29",
    title: "Verification: custom panels and a human check",
    summary: "Every text on the verification panel is editable, you can add your own buttons, and the web flow now includes a human check.",
    features: [
      "Edit every text on the verification panel: title, text, instructions line, verify button label and emoji, footer, and the 'Why verify?' button and its reply.",
      "Hide the 'Why verify?' button or add up to 3 of your own link buttons (rules, website, support…).",
      "Web verification is now three steps: sign in with Discord, press Next, solve a quick image check, done.",
      "The verify page shows your server's icon, also in the browser tab.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-17",
    date: "2026-11-29",
    title: "Premium fixes",
    summary: "More reliable crypto checkout and a clearer Premium page for owners.",
    fixes: [
      "Crypto checkout no longer fails when a price provider is busy: prices now come from Coinbase, Kraken or CoinGecko, whichever answers.",
      "Blockchain checks fall back to a second provider for Bitcoin and Solana.",
      "The Premium page tells you when you already own Premium instead of offering it again.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-16",
    date: "2026-11-29",
    title: "INFERA Premium",
    summary: "A one-time Premium upgrade with card, PayPal and crypto checkout. Everything that was free stays free.",
    features: [
      "Premium is a one-time €4.99 purchase that unlocks premium features on up to 3 servers you manage.",
      "Premium features: custom bot profile, store integrations, branded verification images and higher sticky/timer limits.",
      "New checkout at infera.wtf/premium: card, Apple Pay and Google Pay through Stripe, and Bitcoin, Ethereum, Litecoin, Solana or USDC on Solana.",
      "Every payment is verified with the provider or on the blockchain before Premium unlocks. You get a DM when it does.",
      "Manage your Premium servers and see your payments under Dashboard → Premium.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-15",
    date: "2026-11-29",
    title: "Verification, rebuilt",
    summary: "A full verification system with four methods, a designable panel and your own verify page.",
    features: [
      "Choose how members verify: web page (sign in with Discord), in-server image captcha, one-click button or reaction.",
      "Every server gets its own verify page at infera.wtf/verify/<server>, with your heading, text, colours, background style or image, and a success screen.",
      "Design the Discord verification panel with a live preview and publish or update it from the dashboard, or with the verifypanel command.",
      "Optional unverified role, minimum account age, a log channel for every verification and a welcome DM.",
      "Dashboard shows verified member counts and the latest verifications.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-14",
    date: "2026-11-29",
    title: "New panel look",
    summary: "INFERA's messages now use Discord's new panel layout instead of classic embeds.",
    features: [
      "Command replies, logs, store panels, applications, appeals, starboard and other INFERA messages are shown as panels: an accent-colored frame, sections, images and buttons inside.",
      "Your own messages keep the style you chose. Scheduled messages, sticky messages and timers can now also use the Panel style.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-13",
    date: "2026-11-29",
    title: "Status removed",
    summary: "INFERA no longer shows an activity status.",
    system: ["Removed the listening status, /nowplaying and the now-playing widget."],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-12",
    date: "2026-11-29",
    title: "Listening status keeps its place",
    summary: "INFERA's playlist status now continues where it was after a restart.",
    fixes: [
      "The listening status no longer restarts the playlist from the first song when the bot restarts.",
      "Status, /nowplaying and the dashboard always show the same song and the same second.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-11",
    date: "2026-11-29",
    title: "Help shows slash versions",
    summary: "Small improvements.",
    features: ["help <command> now shows the slash version of the command."],
    system: ["Internal platform tooling improvements."],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-10",
    date: "2026-11-29",
    title: "INFERA is listening",
    summary: "INFERA's status now shows the song it's listening to, with a now-playing card.",
    features: [
      "INFERA's status loops a Spotify playlist: “Listening to <song> — <artist>”, switching songs on their real length.",
      "New /nowplaying command: a card with the album cover, title, artist and an exact progress bar.",
      "Live now-playing widget on the dashboard.",
      "New docs: custom functions, applications, appeals, stores, sticky messages and timers, bot profile and slash commands.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-9",
    date: "2026-11-29",
    title: "Server restore option and custom functions",
    summary: "New opt-in server restore setting, and sandboxed custom functions for selected servers.",
    features: [
      "Account settings: allow INFERA to add you back to a server if it has to be rebuilt (off by default).",
      "Custom Functions (Automation): small JavaScript functions that reply to commands or keywords, run in a locked sandbox. Enabled per server by the INFERA team.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-8",
    date: "2026-11-29",
    title: "400+ commands, bot profile per server",
    summary: "INFERA now has over 400 commands, every one usable as a slash command, and a per-server bot profile.",
    features: [
      "Around 200 new commands: text tools, fonts, encoders, math, unit conversions, server info, channel and role management, extra moderation, games, AFK, snipe and more.",
      "Every command also works as a slash command. Related ones are grouped, like /text mock, /convert length or /xp add.",
      "Bot Profile (Settings → Bot Profile): give INFERA its own name, avatar, banner and bio in your server, with a live preview.",
      "Tic-tac-toe, minesweeper, dice notation, truth or dare and more games.",
    ],
    fixes: [
      "Application panels no longer get replaced after someone applies. Broken panels are repaired automatically.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-7",
    date: "2026-11-29",
    title: "Platform reliability",
    summary: "Behind-the-scenes improvements to how INFERA handles maintenance.",
    system: ["Better handling of planned maintenance windows for the website."],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-6",
    date: "2026-11-29",
    title: "Sticky messages, timers and the update log",
    summary: "Keep messages at the bottom of a channel, post on a schedule, and read every INFERA update in the dashboard.",
    features: [
      "Sticky messages: one per channel, reposted after a quiet moment so busy chats stay clean. Text or embed.",
      "Timers: repeating messages from every 5 minutes to every week, with 'only when active' and 'delete previous'.",
      "Manage both under Community → Sticky & Timers, or with stick, unstick, stickies, timer, timers, timerpause and timerdelete.",
      "New Updates page in the dashboard with the full INFERA update history.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: false,
  },
  {
    version: "2026.11.29-5",
    date: "2026-11-29",
    title: "Applications and ban appeals",
    summary: "Build application forms for staff, partners or whitelists, and let punished members appeal from the website.",
    features: [
      "Applications (Support → Applications): forms with up to 25 questions, answered in Discord page by page.",
      "Question types: short and long text, dropdowns, multiple choice, yes/no, numbers, dates and member pickers, with limits and validation.",
      "Staff review in Discord with Approve, Reject and Ask for info buttons, or from the dashboard inbox with notes and a timeline.",
      "Approvals can give and remove roles, DM the applicant and post an announcement. Cooldowns, open/close times and submission limits included.",
      "New /apply and applicationhistory commands.",
      "Appeals: members appeal bans, timeouts and warnings at infera.wtf/appeal/<server>, even while banned.",
      "Appeals are posted to a staff channel with Accept/Deny buttons; accepting lifts the punishment and DMs the member.",
      "Ban and warning DMs include the appeal link when appeals are on.",
    ],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: true,
  },
  {
    version: "2026.11.29-4",
    date: "2026-11-29",
    title: "Store integrations: SellAuth and Sellix",
    summary: "Connect your SellAuth or Sellix store to show live stock in Discord and give buyer roles automatically.",
    features: [
      "Connect SellAuth (and Sellix in beta) under Economy → Stores. API keys are encrypted.",
      "Live stock panels that update themselves, with buy, refresh and claim buttons.",
      "Members verify purchases with /claim or the Claim purchase button and get buyer roles, including per-product roles.",
      "Restock and sold-out alerts, with an optional role ping.",
      "SellAuth webhook: instant sale announcements and sold-out notices.",
      "New commands: stock, claim, claimpanel and storeclaims.",
    ],
    fixes: ["Red delete buttons on the dashboard are styled correctly again."],
    downtime: "The bot restarts once for about a minute while this update is installed.",
    major: true,
  },
  {
    version: "2026.11.29-3",
    date: "2026-11-29",
    title: "Lookups everywhere",
    summary: "Roblox lookups and server info now work in DMs and group chats.",
    features: [
      "All Roblox lookups (user, avatar, game, group, search, friends, badges) work in DMs and group chats",
      "Server info accepts an invite link or a server ID and works outside servers",
    ],
    downtime: "A few seconds while the bot restarts.",
    major: false,
  },
  {
    version: "2026.11.29-2",
    major: true,
    date: "2026-11-29",
    title: "Invite tracker, uwulock, DM commands and a new help menu",
    summary: "New features for every server, plus a faster, more reliable dashboard.",
    features: [
      "Invite tracker (off by default): see who invited each member, with invites and inviteleaderboard commands.",
      "uwulock and uwulockremove: lock a member into uwu-speak.",
      "Use INFERA in DMs and group chats (server-only commands stay hidden there).",
      "Look up any user, avatar or banner by ID, even outside your server.",
      "New interactive help menu with categories.",
      "In your DMs with INFERA, the clear command deletes everything INFERA sent you.",
      "Commands page: switch commands on and off right in the list.",
    ],
    fixes: ["Dashboard buttons and tabs no longer stall when Discord rate-limits a request."],
    downtime: "The bot restarts once for about a minute while this update is installed.",
  },
  { version: "2026.11.29-1", major: false, date: "2026-11-29", title: "Faster dashboard", summary: "Fixed slow or unresponsive dashboard actions caused by Discord rate limits." },
  { version: "2026.11.28-6", major: false, date: "2026-11-28", title: "Platform tooling", summary: "Internal operator tooling." },
  {
    version: "2026.11.28-5",
    major: false,
    date: "2026-11-28",
    title: "Platform tooling",
    summary: "Internal operator tooling and stability improvements.",
  },
  {
    version: "2026.11.28-4",
    major: false,
    date: "2026-11-28",
    title: "Ticket polish",
    summary: "Formulary panels always ask before opening, richer ticket info embeds and cleaner ticket messages.",
    fixes: ["Formulary buttons always open a form.", "Ticket channels show the member's account age, join date and form answers."],
  },
  {
    version: "2026.11.28-3",
    major: true,
    date: "2026-11-28",
    title: "The new ticket system",
    summary: "Tickets were rebuilt: three panel styles, ticket options with their own forms and staff roles, and much better ticket management. Existing panels and tickets keep working.",
    features: [
      "Three panel styles: buttons, a select menu, or forms that open before the ticket.",
      "Panel builder with live preview: title, description, colour, author, thumbnail, image, footer and fields.",
      "Ticket options: each with its own emoji, description, form (up to 5 questions incl. dropdowns), staff roles, limits and messages.",
      "Claim/unclaim, close with reasons, reopen, delete, move between options, priorities and private staff notes.",
      "HTML transcripts, a ticket log channel and auto-closing of inactive tickets.",
    ],
    fixes: ["Ticket transcripts now work with any ticket channel name."],
    system: ["Your existing ticket settings and panels were not changed."],
    downtime: "The bot restarts once for about a minute while this update is installed.",
  },
  {
    version: "2026.11.28-2",
    major: false,
    date: "2026-11-28",
    title: "Boost notifications and a cleaner dashboard",
    summary: "Thank your boosters automatically, plus a tidier dashboard sidebar. Your existing settings were not changed.",
    features: [
      "Boost notifications: announce every server boost with a custom message or embed (Welcome & Goodbye page).",
      "New placeholders: {server.boost.count}, {server.name} and {user.id}.",
    ],
    fixes: ["Tickets and Analytics now have tabs inside the page instead of extra sidebar entries."],
    system: ["Anti-nuke and anti-raid stay off for new servers until you enable them. Existing servers keep their settings."],
    downtime: "The bot restarts once for about a minute while this update is installed.",
  },
  {
    version: "2026.11.28",
    major: true,
    date: "2026-11-28",
    title: "Smoother dashboard, easier leveling and update notifications",
    summary: "A big stability update for the dashboard and bot. Your server settings were kept exactly as they were.",
    features: [
      "Leveling is easier: about 50 messages per level by default.",
      "Level-up announcements now use a card like the rank card.",
      "Announcements can be sent as a normal message or a Discord embed.",
      "Suggestions show the author's avatar and a mention.",
      "Update notifications: server owners get release notes by DM (can be turned off on the dashboard).",
    ],
    fixes: [
      "Settings now always save the exact value you entered and apply to the bot immediately.",
      "Number fields can be cleared and retyped (no more stuck 0).",
      "Dashboard no longer freezes when switching tabs or typing long texts.",
      "Dropdown menus always appear above other content.",
      "Server icons and member counts display correctly.",
    ],
    system: [
      "Dashboard sessions stay active while you use them.",
      "Faster page loads and instant tab switching.",
    ],
  },
];

/** Newest release that should be announced to server owners. */
export const LATEST_RELEASE: ReleaseNote | undefined = RELEASES.find((release) => release.major);
