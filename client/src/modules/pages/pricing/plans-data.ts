// Shared static pricing copy for the public /pricing page and the in-app
// "Choose Your Plan" section. These tiers don't exist in Stripe yet, so
// there is no live selection action tied to them — display only.

export const SELF_SERVE_PLANS = [
  {
    icon: "fa-rocket",
    tag: "Self-serve · 1 marketplace",
    name: "Starter",
    description: "The complete platform for one Amazon marketplace.",
    price: "$49",
  },
  {
    icon: "fa-chart-line",
    tag: "Self-serve · 2 marketplaces",
    name: "Growth",
    description: "Run the platform across two Amazon marketplaces.",
    price: "$79",
  },
  {
    icon: "fa-layer-group",
    tag: "Self-serve · 3 marketplaces",
    name: "Scale",
    description: "Manage three Amazon marketplaces on one plan.",
    price: "$129",
  },
  {
    icon: "fa-infinity",
    tag: "Self-serve · 4+ marketplaces",
    name: "Unlimited",
    description: "Four or more Amazon marketplaces, unlimited.",
    price: "$179",
  },
];

export const MANAGED_SERVICE = {
  tag: "Managed service",
  name: "We run it for you",
  description: "Done-for-you management by the team that built the tool.",
  price: "$499",
  note: "Flat monthly fee · cancel anytime · never free",
  features: [
    "A dedicated Amazon PPC specialist on your account",
    "Strategy, bids, keywords and negatives handled for you",
    "The same live dashboard, full transparency",
    "Regular reviews and reporting",
    "Everything in the self-serve platform, run by experts",
  ],
};
