-- How each event code did, one row per event (read only; no email or name is read):
--   npx --yes wrangler@4 d1 execute genclass-dashboard --remote --file telemetry-worker/scripts/event-report.sql
-- redeemed   people who used the code
-- connected  of those, how many have an app that sent data on any day since they redeemed
-- day_30     of those, how many have an app that sent data 30 days or more after they redeemed
-- paying     of those, how many have a subscription now
SELECT e.event, e.code, e.max_uses AS places, substr(e.closes, 1, 10) AS closes,
  COUNT(r.account_id) AS redeemed,
  COALESCE(SUM(EXISTS (SELECT 1 FROM projects p JOIN daily d ON d.token = p.token WHERE p.account_id = r.account_id AND d.day >= substr(r.redeemed, 1, 10))), 0) AS connected,
  COALESCE(SUM(EXISTS (SELECT 1 FROM projects p JOIN daily d ON d.token = p.token WHERE p.account_id = r.account_id AND d.day >= date(r.redeemed, '+30 days'))), 0) AS day_30,
  COALESCE(SUM(EXISTS (SELECT 1 FROM accounts a WHERE a.id = r.account_id AND a.plan IS NOT NULL AND a.plan <> 'free' AND a.subscription_status IN ('active', 'past_due'))), 0) AS paying
FROM event_codes e LEFT JOIN event_redemptions r ON r.code = e.code
GROUP BY e.code ORDER BY redeemed DESC, e.closes;
