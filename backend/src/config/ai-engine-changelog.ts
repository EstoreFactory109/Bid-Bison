/**
 * ai-engine-changelog.ts
 *
 * When the AI's bid rules and conditions changed in code, in plain words. The AI progress
 * report (services/ai-progress-report.service.ts) prints the entries inside its window, so a
 * reader can tie a change in the results to a change in the engine.
 *
 * ADD AN ENTRY WHENEVER THE AI'S CONDITIONS CHANGE (raise/cut rules, the check cycle, verdict
 * rules, the comparison group, caps, Autopilot planning or harvesting). Date = the day the
 * change was committed (YYYY-MM-DD). Report text: no em dashes.
 *
 * Derived from git history and CLAUDE.md (4.7a-2, 4.7a-3, 4.7c) on 13 Nov 2026.
 */

export interface EngineChange {
  date: string;
  title: string;
  description: string;
}

export const AI_ENGINE_CHANGELOG: readonly EngineChange[] = [
  {
    date: '2026-06-16',
    title: 'AI Strategies launched',
    description: 'Bid presets for SP, SB and SD. Each strategy is a master rule with ordered tiers whose conditions are multiples of the target ACoS.',
  },
  {
    date: '2026-07-21',
    title: 'SB and SD bid automation runs',
    description: 'AI strategies on Sponsored Brands and Sponsored Display campaigns started changing bids; SP apply failures fixed.',
  },
  {
    date: '2026-09-25',
    title: 'Autopilot introduced',
    description: 'An AI plan picks one strategy per campaign and switches it on, within the seller\'s bid floor and ceiling.',
  },
  {
    date: '2026-10-06',
    title: 'Autopilot starts on "Do it for me"',
    description: 'New Autopilot setups apply plans automatically instead of waiting for approval.',
  },
  {
    date: '2026-10-13',
    title: 'Autopilot product scope and monthly budget',
    description: 'Autopilot can be limited to chosen products, and a monthly budget cap is paced daily (practice mode unless switched live).',
  },
  {
    date: '2026-10-14',
    title: 'AI check with hold and keep',
    description: 'Every change is measured before it is touched again: under 7 days or 20 clicks it is left alone; a change that worked is kept for up to 14 days; a flat or worse change lets the rules run again.',
  },
  {
    date: '2026-10-27',
    title: 'One 48-hour check per account',
    description: 'All AI strategies of an account run in the same check every 48 hours, instead of each on its own cycle.',
  },
  {
    date: '2026-10-27',
    title: 'Autopilot harvesting and blocking live',
    description: 'Autopilot adds winning search terms as keywords and blocks wasteful ones in the campaign where they wasted money.',
  },
  {
    date: '2026-10-27',
    title: 'Circuit breaker counts established campaigns only',
    description: 'The spend breaker ignores campaigns under 14 days old and does not pause in the 7 days after a resume.',
  },
  {
    date: '2026-10-28',
    title: 'Breaker pause lifts itself',
    description: 'A circuit-breaker pause is re-checked daily and Autopilot resumes when the last 7 days no longer trip it.',
  },
  {
    date: '2026-11-04',
    title: 'One plan, no overlapping strategies',
    description: 'A new Autopilot plan retires every earlier Autopilot strategy, and two switched-on AI strategies on the same campaign are refused.',
  },
  {
    date: '2026-11-05',
    title: 'Bids never below the marketplace minimum',
    description: 'Strategies saved with a floor under Amazon\'s minimum bid are lifted to it.',
  },
  {
    date: '2026-11-05',
    title: 'Comparison group (10%)',
    description: 'A fixed 10% of each account\'s keywords is never changed by AI bid rules; their would-be changes are recorded to measure the AI against.',
  },
  {
    date: '2026-11-05',
    title: 'Cautious raises and rollback of bad raises',
    description: 'A raise needs 20 clicks, 2 orders and ACoS at or under target, no earlier raise judged flat or worse, and moves at most 15%. A raise judged worse is taken back.',
  },
  {
    date: '2026-11-06',
    title: 'Comparison group set to 5%',
    description: 'The share of keywords kept unchanged as the comparison group was lowered to 5%.',
  },
  {
    date: '2026-11-12',
    title: 'Cautious cuts on selling keywords',
    description: 'On a keyword with orders, a cut needs 20 clicks (30 with one order), moves at most 10%, and is not repeated after a cut that cost sales. A cut judged worse is rolled back.',
  },
  {
    date: '2026-11-12',
    title: 'Direction guard and one change per check',
    description: 'A raise rule never lowers a bid and a cut rule never raises one; each keyword is changed at most once per check.',
  },
  {
    date: '2026-11-12',
    title: 'Fairer verdicts, comparison group back to 10%',
    description: 'Changes are judged against how untouched keywords of the campaign (or account) moved; a cut on a no-sales keyword that brought spend down 10% counts as worked. Comparison group back to 10%.',
  },
  {
    date: '2026-11-13',
    title: 'Your own lower bid is the AI\'s ceiling',
    description: 'A bid a person lowered (console, app or B Mate) is a ceiling for the AI for 14 days: it may lower it, never raise above it.',
  },
  {
    date: '2026-11-13',
    title: 'Waste rule and stock bands',
    description: 'Keywords with no order and spend above the allowed cost per order are cut, at most 20% a check. Stock rules can cap the SP max bid by days of stock cover.',
  },
  {
    date: '2026-11-16',
    title: 'Amazon\'s own minimum bid per ad type',
    description: 'Bids are never cut below the minimum Amazon has stated for that ad type on the account (Sponsored Brands UK: 0.15), so those cuts are no longer refused.',
  },
  {
    date: '2026-11-16',
    title: 'Sponsored Brands guards match Display',
    description: 'Sponsored Brands bids are decided from the minimum when below it (a cut can no longer raise a bid), campaigns billed per thousand impressions are left alone, and brand theme targets are no longer counted in checks.',
  },
  {
    date: '2026-11-24',
    title: 'Ad expert review: gentler cuts, easier raises, settled data',
    description: 'Cuts on keywords with no sale move at most 40% a check (25% in the first 3 weeks of the AI on an account), and only after 1.5 / conversion rate clicks (at least 10). Keywords that sell move towards the bid that puts them on target, 10% to 25% a check by how far over target they are. Raises also allowed at 10 clicks and 1 order when ACoS is at most 0.7 x target, 10% to 25% a step by how far under target. After a rollback the same move is blocked for 30 days, then half a step until day 60. Any bid change a person made in the last 14 days is left alone. The last 3 days (SP) or 7 days (SB) are left out of the window the AI reads; low-traffic changes are judged after 21 days instead of 14. Default bid ceiling from order value x target ACoS x conversion rate. Day-parting boosts stop at 70% of the budget and never go above +30%.',
  },
  {
    date: '2026-11-24',
    title: 'AI tunes the Top of Search boost',
    description: 'On SP campaigns of AI strategies and Autopilot, the AI moves the Top of Search placement boost 10 points a check: up when Top of Search ACoS is 25% or more below Rest of Search, down when 25% or more above (or no sale after spending 1.25 x what Rest of Search pays per order). Needs 30 Top of Search and 10 Rest of Search clicks over 14 settled days, at most one change per campaign every 14 days, 0% to 100% and never above the account placement limit. Bids in a campaign whose boost moved wait for the next check. The bid hold for placements now allows for the highest boost only when Top of Search takes more than half the spend, otherwise for the boost of the placement that takes the most (none when that is off Amazon).',
  },
  {
    date: '2026-11-24',
    title: 'Harvest campaigns and slower blocking',
    description: 'Autopilot blocks a search term with no order only after 2 / the account conversion rate clicks (at least the old minimum). With AUTOPILOT_HARVEST_CAMPAIGNS on, winners from automatic campaigns go to one exact-match harvest campaign per parent product (created on Do it for me, suggested on Ask me first; budget = the terms 30-day spend / 30 x 1.5, at least 10, held at the account max) and are blocked as negative exact in the automatic ad group they came from.',
  },
  {
    date: '2026-11-24',
    title: 'Safety check stops raises before pausing, monthly budget at 90%',
    description: 'The spend safety check now also needs ACoS above the target. Spend up over 50% (ACoS worse and above target) stops every AI bid raise on the account and marketplace instead of pausing Autopilot; cuts, negatives and the rest carry on. Spend up 100% or more still pauses. Either ends only after at least 7 days and 3 days in a row back within limits, with an email when it starts and when it ends. Once 90% of the monthly budget is spent the AI stops raising bids until the 1st; at the cap, campaigns go to the minimum daily budget, or pause if the seller chose that.',
  },
  {
    date: '2026-11-24',
    title: 'Stock rules: bids as a % of the bid, resume on received stock',
    description: 'A stock rule band can cap each keyword at a % of its bid, taken once when the product enters the band and kept until it leaves (another % band starts from the bid before the first cut). New stock rules and the stock rule Autopilot creates: 75% of the bid under 30 days of cover, 50% under 14, pause under 7, ads back at 10. Units Amazon is receiving can delay a pause but never switch ads back on: resuming reads fulfillable stock only. Saved rules are unchanged.',
  },
  {
    date: '2026-11-24',
    title: 'One strategy per lever: AI strategies and Rule Book bid rules',
    description: 'A switched-on Rule Book bid rule and an AI bid strategy no longer set bids on the same campaign: saving or switching on either one over the other is refused until the seller picks which controls the bids, and the campaign is taken out of the other one (History records it). Autopilot leaves campaigns in a seller Rule Book bid rule alone, when planning and again when a plan is switched on. Search term, budget and stock rules still run alongside.',
  },
  {
    date: '2026-11-24',
    title: 'Ad expert round 2: learning period, low impressions, comparison group, locks',
    description: 'No cut on a keyword that sells under 1.1 x target, a 5% step between 1.1 and 1.25 x. Raise tiers read the latest days, cut tiers keep the lag; Sponsored Display lag 7 days. A cut that brings a keyword at 2 x target or more to target counts as worked. Comparison group 5% (3% at 10,000+ keywords), the top 10% spenders never in it, a new group every 90 days, and the seller can switch it off. Keywords the seller locks are never changed. Learning period when the AI starts: 14 days for a new signup, 7 for an existing account; only keywords losing money badly are cut (at most 25%), the rest is reported as what the AI would have done. Keywords live 14+ days with under 100 impressions in 14 days, in campaigns not running out of budget, are raised 20% a check up to the strategy ceiling and the account max; after 3 raises with still no traffic they are left. Optional: keywords above the account max that sell at or under target keep their bid, unprofitable ones come down 10% a day.',
  },
  {
    date: '2026-12-14',
    title: 'A change is judged only on what the bid caused',
    description: 'A bid works through clicks, so a change is now judged worked or worse only when clicks moved the way the bid did (a raise that was followed by fewer clicks, or a cut that was followed by as many clicks, says nothing about the bid), and a sales drop or wasted spend counts only when the orders are clearly short of what was expected (3 or more expected orders, and well under them). Everything else is inconclusive and left out of the success rate. On the week of 7 to 13 Dec 2026 this turned 18 of 22 "made it worse" verdicts into inconclusive (most rested on 0 to 2 orders after, or on clicks that fell after a 1p raise); those had been rolled back as failures, so the AI churned on chance. Earlier verdicts are not rewritten.',
  },
  {
    date: '2026-12-15',
    title: 'Top of Search tuning only with the seller\'s permission',
    description: 'The AI check moved the Top of Search boost on every account with an AI strategy, with no switch to stop it (That Mouse keeps placements at 0%). It now runs only when Autopilot\'s "Change placement modifiers" is on, and only on the campaigns Autopilot runs. Placement changes in History can now be undone.',
  },
  {
    date: '2026-12-15',
    title: 'A raise that now pays is not taken back',
    description: 'A raise judged "made it worse" was rolled back even when the keyword was selling at or under the target ACoS by the time of the next check. Of the 70 raises taken back between 16 Nov and 14 Dec 2026, 41 were on keywords selling at or under target (Jack 31), and those were the cuts that cost sales. Now a raise is rolled back only while the keyword has no sale or sells above the target ACoS. Cuts and their rollbacks are unchanged.',
  },
];

/** The entries dated inside [from, to] (YYYY-MM-DD, inclusive), oldest first. */
export function engineChangesBetween(from: string, to: string, list: readonly EngineChange[] = AI_ENGINE_CHANGELOG): EngineChange[] {
  return list.filter((e) => e.date >= from && e.date <= to).sort((a, b) => a.date.localeCompare(b.date));
}
