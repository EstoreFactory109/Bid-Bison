import { safeJsonParse } from "../config";

/**
 * The Amazon Ads profile id of the account picked in the header switcher, read from the
 * global context's `selected_account` (a JSON string). Only Advertising-API accounts carry
 * one; SP-API accounts and unreadable values give undefined.
 */
export const advertisingProfileId = (selectedAccount: unknown): string | undefined => {
  const acc = safeJsonParse(selectedAccount as string);
  return acc?.credential_type === "Advertising-API" ? (acc?.profile_id ?? undefined) : undefined;
};
