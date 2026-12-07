/**
 * Importing this file registers every model once.
 * Each model file reuses `mongoose.models.X` so Next.js hot reload never registers a model twice.
 */
import Admin from "./Admin.js";
import Session from "./Session.js";
import LoginAttempt from "./LoginAttempt.js";
import Contact from "./Contact.js";
import ContactGroup from "./ContactGroup.js";
import Campaign from "./Campaign.js";
import CampaignRecipient from "./CampaignRecipient.js";
import MessageTemplate from "./MessageTemplate.js";
import Media from "./Media.js";
import MessageLog from "./MessageLog.js";
import ScheduledCampaign from "./ScheduledCampaign.js";
import WebhookEvent from "./WebhookEvent.js";
import PendingStatus from "./PendingStatus.js";
import ActivityLog from "./ActivityLog.js";
import AppSetting from "./AppSetting.js";
import Unsubscribe from "./Unsubscribe.js";
import ImportJob from "./ImportJob.js";
import ImportRow from "./ImportRow.js";

export const models = {
  Admin, Session, LoginAttempt, Contact, ContactGroup, Campaign, CampaignRecipient, MessageTemplate,
  Media, MessageLog, ScheduledCampaign, WebhookEvent, PendingStatus, ActivityLog, AppSetting, Unsubscribe, ImportJob, ImportRow,
};

export {
  Admin, Session, LoginAttempt, Contact, ContactGroup, Campaign, CampaignRecipient, MessageTemplate,
  Media, MessageLog, ScheduledCampaign, WebhookEvent, PendingStatus, ActivityLog, AppSetting, Unsubscribe, ImportJob, ImportRow,
};
