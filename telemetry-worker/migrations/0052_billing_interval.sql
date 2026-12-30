-- How an account's subscription is billed: 'monthly' or 'yearly' (src/plans.ts Interval), written by the Stripe webhook
-- with the plan (src/stripe.ts applySubscription). The billing page, the trial's line and the genclass command say what
-- the next charge is from it. NULL: no subscription, or one last written before this column; every Solo Dev
-- subscription from then is monthly, as Solo Dev had no yearly price.
ALTER TABLE accounts ADD COLUMN billing_interval TEXT;
