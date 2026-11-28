
## Release rule (always)

**Owner override (2026-11-29): announce nothing until the owner asks again.** Every changelog entry
uses `major: false` and no PlatformNotification rows are inserted. This overrides the rule below.

Before every bot/dashboard update that restarts the bot or changes behaviour, add a new
entry at the TOP of `packages/shared/src/changelog.ts` (unique `version`, include
`downtime` if the bot restarts). Set `major: true` ONLY for major updates; minor fixes
are not announced. For major updates, insert the PlatformNotification row before
deploying so owners see it before the restart. On startup the bot publishes it to every dashboard
(infera.wtf/dashboard/notifications) and DMs server owners who enabled update DMs.

Never reset or overwrite existing server configuration or user data. Database changes
must be additive (new tables/nullable columns, `IF NOT EXISTS`). New defaults apply only
to servers that never set the value.
