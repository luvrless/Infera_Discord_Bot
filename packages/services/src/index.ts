import type { PrismaClient } from "@infera/database";
import type { Cache } from "@infera/shared";
import { AnalyticsService } from "./analytics-service";
import { AuditService } from "./audit-service";
import { GuildConfigService } from "./config-service";
import { DiscordApi } from "./discord-api";
import { EconomyService } from "./economy-service";
import { GiveawayService } from "./giveaway-service";
import { LevelingService } from "./leveling-service";
import { ModerationService } from "./moderation-service";
import { PermissionService } from "./permission-service";
import { RealtimeService } from "./realtime-service";
import { ReminderService } from "./reminder-service";
import { SchedulerService } from "./scheduler-service";
import { SuggestionService } from "./suggestion-service";
import { PlatformNotificationService } from "./platform-notification-service";
import { PlatformService } from "./platform-service";
import { TicketService } from "./ticket-service";
import { StoreService } from "./store-service";
import { ApplicationService } from "./application-service";
import { AppealService } from "./appeal-service";
import { PostingService } from "./posting-service";
import { BotProfileService } from "./bot-profile-service";
import { CustomFunctionService } from "./custom-function-service";
import { VerificationService } from "./verification-service";
import { PremiumService } from "./premium-service";
import { UserSettingsService } from "./user-settings-service";
import { AutomodService } from "./automod-service";

export interface ServiceContainer {
  db: PrismaClient;
  cache: Cache;
  discord: DiscordApi;
  realtime: RealtimeService;
  audit: AuditService;
  analytics: AnalyticsService;
  config: GuildConfigService;
  permissions: PermissionService;
  moderation: ModerationService;
  leveling: LevelingService;
  economy: EconomyService;
  tickets: TicketService;
  platform: PlatformService;
  giveaways: GiveawayService;
  suggestions: SuggestionService;
  platformNotifications: PlatformNotificationService;
  reminders: ReminderService;
  scheduler: SchedulerService;
  stores: StoreService;
  applications: ApplicationService;
  appeals: AppealService;
  posting: PostingService;
  botProfile: BotProfileService;
  customFunctions: CustomFunctionService;
  verification: VerificationService;
  premium: PremiumService;
  automod: AutomodService;
  userSettings: UserSettingsService;
}

export interface ServiceOptions {
  db: PrismaClient;
  cache: Cache;
  discordToken: string;
  /** The bot's own user ID, required for ticket channel overwrites. */
  botUserId: string;
  /**
   * Persist realtime envelopes to the database so other processes can relay
   * them. Enable when REDIS_URL is not configured.
   */
  realtimeOutbox?: boolean;
}

/** Wire every service once; all processes share this container shape. */
export function createServices(options: ServiceOptions): ServiceContainer {
  const { db, cache, discordToken, botUserId } = options;
  const discord = new DiscordApi(discordToken);
  const realtime = new RealtimeService(cache, options.realtimeOutbox ? { outbox: db } : {});
  const audit = new AuditService(db);
  const analytics = new AnalyticsService(db, realtime);
  const config = new GuildConfigService(db, cache, realtime);
  const permissions = new PermissionService(config);
  const moderation = new ModerationService(db, discord, config, realtime, audit, analytics, cache);
  const leveling = new LevelingService(db, config, realtime, analytics, cache, discord);
  const economy = new EconomyService(db, config, realtime, analytics, cache);
  const tickets = new TicketService(db, discord, config, realtime, analytics, audit, cache, botUserId);
  const giveaways = new GiveawayService(db, discord, config, realtime, analytics);
  const suggestions = new SuggestionService(db, discord, config, realtime);
  const platformNotifications = new PlatformNotificationService(db);
  const platform = new PlatformService(db, cache);
  const reminders = new ReminderService(db);
  const scheduler = new SchedulerService(db, discord);
  const stores = new StoreService(db, cache);
  const applications = new ApplicationService(db, discord);
  const appeals = new AppealService(db, discord, config);
  const posting = new PostingService(db, cache);
  const botProfile = new BotProfileService(db, discord, cache, botUserId);
  const customFunctions = new CustomFunctionService(db, cache, platform);
  const verification = new VerificationService(db, discord, config, cache);
  const premium = new PremiumService(db, cache);
  const automod = new AutomodService(discord);
  const userSettings = new UserSettingsService(db, cache);
  botProfile.requirePremium = (guildId) => premium.requireGuildPremium(guildId, "A custom bot profile");
  stores.maxStores = async (guildId) => (await premium.limits(guildId)).storeConnections;
  posting.limitsFor = (guildId) => premium.limits(guildId);
  scheduler.isFrozen = (guildId: string) => platform.isBlacklisted("frozen", guildId);

  return {
    db,
    cache,
    discord,
    realtime,
    audit,
    analytics,
    config,
    permissions,
    moderation,
    leveling,
    economy,
    tickets,
    giveaways,
    suggestions,
    platformNotifications,
    platform,
    reminders,
    scheduler,
    stores,
    applications,
    appeals,
    posting,
    botProfile,
    customFunctions,
    verification,
    premium,
    automod,
    userSettings,
  };
}

export * from "./types";
export type {
  DiscordChannel,
  DiscordGuild,
  DiscordMember,
  DiscordMessage,
  DiscordRole,
  DiscordUser,
} from "./discord-api";
export { AnalyticsService } from "./analytics-service";
export { AuditService } from "./audit-service";
export { GuildConfigService, MODULES } from "./config-service";
export { PlatformNotificationService, type PlatformNotificationView } from "./platform-notification-service";
export { PlatformService } from "./platform-service";
export { DiscordApi, guildMemberCount } from "./discord-api";
export { EconomyService } from "./economy-service";
export { CustomFunctionService, MAX_FUNCTIONS, type FunctionInput, type FunctionOutput, type RunResult } from "./custom-function-service";
export { BotProfileService, type BotProfileView } from "./bot-profile-service";
export { PostingService, postBody, MAX_STICKIES, MAX_TIMERS, MIN_TIMER_MINUTES } from "./posting-service";
export { AppealService, APPEALABLE_TYPES } from "./appeal-service";
export { ApplicationService, formView, submissionView, type FormView, type SubmissionView } from "./application-service";
export { StoreService, type PublicStore, type ClaimResult, type StoreShop } from "./store-service";
export { GiveawayService } from "./giveaway-service";
export { LevelingService, levelFromXp, xpForLevel } from "./leveling-service";
export { ModerationService } from "./moderation-service";
export { PermissionService } from "./permission-service";
export { REALTIME_OUTBOX_SOURCE, RealtimeService } from "./realtime-service";
export { ReminderService } from "./reminder-service";
export { SchedulerService } from "./scheduler-service";
export { SuggestionService } from "./suggestion-service";
export { TicketService } from "./ticket-service";
export { VerificationService, accountCreatedAt, type VerifyOutcome } from "./verification-service";
export { PremiumService } from "./premium-service";
export { AutomodService, AUTOMOD_SECTIONS, type AutomodSection, type AutomodSectionConfig, type AutomodOverview } from "./automod-service";
export { UserSettingsService } from "./user-settings-service";
