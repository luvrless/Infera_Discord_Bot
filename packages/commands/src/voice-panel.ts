import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from "discord.js";

/** Control panel for join-to-create voice channels (buttons handled by the bot). */
export function voicePanel(lobbyId?: string | null) {
  const embed = new EmbedBuilder()
    .setColor(0xd6d6db)
    .setTitle("🔊 Voice channel controls")
    .setDescription(
      [
        lobbyId ? `Join <#${lobbyId}> to get your own voice channel, then control it here.` : "Join the join-to-create channel to get your own voice channel, then control it here.",
        "",
        "🔒 **Lock** / 🔓 **Unlock** — stop or allow new people joining",
        "🙈 **Hide** / 👁️ **Show** — hide the channel from everyone else",
        "👥 **Limit** — how many people can join",
        "✏️ **Rename** — change the channel name",
        "👢 **Kick** — remove someone from your channel",
        "✅ **Permit** — let someone in while it's locked",
        "👑 **Claim** — take over a channel whose owner left",
        "🔁 **Transfer** — give your channel to someone else",
        "🗑️ **Delete** — delete your channel",
      ].join("\n"),
    )
    .setFooter({ text: "Only the channel owner (or staff) can use these." });
  const button = (id: string, label: string, emoji: string, style = ButtonStyle.Secondary) =>
    new ButtonBuilder().setCustomId(`tv:${id}`).setLabel(label).setEmoji(emoji).setStyle(style);
  const rows = [
    new ActionRowBuilder<ButtonBuilder>().addComponents(button("lock", "Lock", "🔒"), button("unlock", "Unlock", "🔓"), button("hide", "Hide", "🙈"), button("show", "Show", "👁️")),
    new ActionRowBuilder<ButtonBuilder>().addComponents(button("limit", "Limit", "👥"), button("rename", "Rename", "✏️"), button("kick", "Kick", "👢"), button("permit", "Permit", "✅")),
    new ActionRowBuilder<ButtonBuilder>().addComponents(button("claim", "Claim", "👑"), button("transfer", "Transfer", "🔁"), button("delete", "Delete", "🗑️", ButtonStyle.Danger)),
  ];
  return { embeds: [embed], components: rows };
}
