-- What the emails from Karan did (src/founder.ts): replies, activation and conversion, for the accounts made since they
-- began next to those made in the 12 weeks before. Read only, and no address, name or app is in the answer.
--
--   npx --yes wrangler@4 d1 execute genclass-dashboard --remote --command="$(cat scripts/founder-numbers.sql)"
--
-- An account counts by the day it was made, not by whether an email reached it, so the two rows are alike. An account
-- with no email (GitHub) or at genclass.dev is in neither. The three "of ..." shares are of accounts at least 14 days
-- old. The two rows are different weeks, not an experiment: small numbers say little, so read the replies.
WITH began AS (SELECT MIN(a.created) AS t FROM accounts a JOIN founder_emails f ON f.account_id = a.id WHERE f.kind = 'welcome' AND f.ok = 1),
who AS (
  SELECT a.id, a.created >= b.t AS since, julianday('now') - julianday(a.created) >= 14 AS old,
    (SELECT MIN(p.created) FROM projects p WHERE p.account_id = a.id) AS app,
    (SELECT MIN(p.first_event) FROM projects p WHERE p.account_id = a.id) AS live,
    a.plan <> 'free' AND a.subscription_status = 'active' AND a.stripe_mode = 'live' AS pays,
    julianday(a.created) AS made
  FROM accounts a, began b
  WHERE a.email IS NOT NULL AND lower(a.email) NOT LIKE '%@genclass.dev' AND julianday(a.created) >= julianday(b.t) - 84
)
SELECT CASE WHEN w.since THEN 'since the emails' ELSE '12 weeks before' END AS accounts_made,
  COUNT(*) AS accounts,
  SUM(EXISTS (SELECT 1 FROM founder_emails f WHERE f.account_id = w.id AND f.kind = 'welcome' AND f.ok = 1)) AS welcomed,
  SUM(EXISTS (SELECT 1 FROM founder_emails f WHERE f.account_id = w.id AND f.kind = 'reply')) AS replied,
  SUM(EXISTS (SELECT 1 FROM founder_emails f WHERE f.account_id = w.id AND f.kind = 'stop')) AS stopped,
  SUM(w.old) AS of_14_days_old,
  SUM(w.old AND COALESCE(julianday(w.app) - w.made <= 14, 0)) AS added_an_app_in_14_days,
  SUM(w.old AND COALESCE(julianday(w.live) - w.made <= 14, 0)) AS sent_data_in_14_days,
  SUM(w.old AND w.pays) AS pays_now
FROM who w GROUP BY w.since ORDER BY w.since DESC;
