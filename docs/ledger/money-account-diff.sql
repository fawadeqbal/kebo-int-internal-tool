-- Read only. Which documents are behind a money account's difference in the ledger check.
-- When the check says an account differs ("account Cash (USD) ledger 141,482.30 vs today's figures 147,800.30"),
-- this says which documents it is. Run with the company's slug and the account's name and currency; on the server,
-- from the app's folder (as ci-deploy.sh runs psql), quoting a name with spaces:
--   sudo docker compose exec -T db psql -U kebo -d kebo -v slug=codecrood -v "account=Cash" -v cur=USD \
--     -f - < docs/ledger/money-account-diff.sql
--
-- 1. The account found, and its two totals: they should be the check's two figures (none found: a name mistyped).
-- 2. Document by document, what the cash book counts on the account against what the ledger posted there for it.
--    kind/document: the ledger's source (account = the opening balance, movement = a payment, a refund or a move
--    between accounts, expense = a cost, its repayment or its later payment); a document only on one side: its
--    posting is missing (or was not reversed when it was removed); both sides, other amounts: a rate or a charge.
--    The `account` row is the opening balance less the live documents dated before the opening day, as the
--    ledger posts it; a difference left there means the opening line itself is off (see 3).
-- 3. Documents with postings on both sides of the opening day: one dated before it and removed on or after it
--    leaves the ledger's opening line short by its amount, and has no row in 2 (it nets to 0).

\pset footer on

-- 1. The account and its totals.
with acct as (
  select a.id, a.name, a.currency, a.opening_on, a.opening_balance
    from money_accounts a join companies c on c.id = a.company_id
   where c.slug = :'slug' and a.name = :'account' and a.currency::text = :'cur'
)
select acct.name, acct.currency, acct.opening_on, acct.opening_balance,
       (acct.opening_balance + coalesce((
          select sum(x) from (
            select case direction when 'in' then amount else -amount end as x from money_movements
             where account_id = acct.id and voided_at is null and value_date >= acct.opening_on
            union all select allocatable from money_movements
             where to_account_id = acct.id and direction = 'move' and voided_at is null and value_date >= acct.opening_on
            union all select -amount from expenses where account_id = acct.id and voided_at is null and spent_on >= acct.opening_on
            union all select -amount from expenses where repaid_account_id = acct.id and voided_at is null and repaid_on >= acct.opening_on
          ) y), 0)) as cash_book_balance,
       coalesce((select sum(debit - credit) from ledger_entries where account = 'money:' || acct.id::text), 0) as ledger_balance
  from acct;

-- 2. Document by document.
with acct as (
  select a.id, a.opening_on, a.opening_balance
    from money_accounts a join companies c on c.id = a.company_id
   where c.slug = :'slug' and a.name = :'account' and a.currency::text = :'cur'
),
docs as (
  -- Every live document on the account, whatever its day: what it moves on the account, and its day.
  select 'movement' as kind, m.id::text as id, case m.direction when 'in' then m.amount else -m.amount end as amount, m.value_date as day
    from money_movements m, acct where m.account_id = acct.id and m.voided_at is null
  union all
  select 'movement', m.id::text, m.allocatable, m.value_date
    from money_movements m, acct where m.to_account_id = acct.id and m.direction = 'move' and m.voided_at is null
  union all
  select 'expense', e.id::text, -e.amount, e.spent_on
    from expenses e, acct where e.account_id = acct.id and e.voided_at is null
  union all
  select 'expense', e.id::text, -e.amount, e.repaid_on
    from expenses e, acct where e.repaid_account_id = acct.id and e.voided_at is null and e.repaid_on is not null
),
book as (
  -- The opening line as the ledger posts it: the opening balance less what is dated before the opening day.
  select 'account' as kind, acct.id::text as id,
         acct.opening_balance - coalesce((select sum(amount) from docs where day < acct.opening_on), 0) as amount
    from acct
  union all
  select kind, id, amount from docs
),
b as (select kind, id, sum(amount) as amount from book group by 1, 2),
led as (
  select l.source_type as kind, l.source_id as id, sum(l.debit - l.credit) as amount,
         string_agg(distinct l.ref, ', ') as refs, min(l.date) as first_day, max(l.date) as last_day
    from ledger_entries l, acct where l.account = 'money:' || acct.id::text
   group by 1, 2
)
select coalesce(b.kind, led.kind) as kind, coalesce(b.id, led.id) as document, led.refs,
       b.amount as cash_book, led.amount as ledger, coalesce(b.amount, 0) - coalesce(led.amount, 0) as difference,
       led.first_day, led.last_day
  from b full join led on led.kind = b.kind and led.id = b.id
 where coalesce(b.amount, 0) <> coalesce(led.amount, 0)
 order by abs(coalesce(b.amount, 0) - coalesce(led.amount, 0)) desc;

-- 3. Documents posted on both sides of the opening day.
with acct as (
  select a.id, a.opening_on
    from money_accounts a join companies c on c.id = a.company_id
   where c.slug = :'slug' and a.name = :'account' and a.currency::text = :'cur'
)
select l.source_type as kind, l.source_id as document, string_agg(distinct l.ref, ', ') as refs,
       sum(l.debit - l.credit) filter (where l.date < acct.opening_on) as before_opening,
       sum(l.debit - l.credit) filter (where l.date >= acct.opening_on) as from_opening
  from ledger_entries l, acct
 where l.account = 'money:' || acct.id::text and l.source_type <> 'account'
 group by 1, 2
having coalesce(sum(l.debit - l.credit) filter (where l.date < acct.opening_on), 0) <> 0
   and coalesce(sum(l.debit - l.credit) filter (where l.date >= acct.opening_on), 0) <> 0;
