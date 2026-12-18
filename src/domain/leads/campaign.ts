/**
 * The key a campaign is matched on, between Meta leads and the owner's marketing expenses:
 * Unicode-normalised, trimmed, inner spaces collapsed, lower case. "New  Year Transformation " and
 * "new year transformation" are one campaign.
 */
export const campaignKeyOf = (campaign: string): string =>
  campaign.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
