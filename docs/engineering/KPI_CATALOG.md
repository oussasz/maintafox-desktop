# KPI Catalog

Single source of truth for Maintafox measurable outcomes.  
Update this file **before** (or as part of) any schema / workflow / UI that enables or improves a KPI.

Agent rule: `docs/agent-rules/kpi-catalog.md`

---

## How to add a KPI

1. Assign the next free `KPI-NNN` id in this file.
2. Copy the template below — every indicator uses the **same** shape.
3. List required persisted fields and formula inputs explicitly.
4. Note derived metrics, future dashboards, reports, audit, and AI hooks.
5. Set `Status` honestly (`Planned` | `Partial` | `Implemented`).

### Template

```markdown
# KPI-NNN

Nom:
…

Module:
…

Description:
…

Formula:
…

Inputs:
- …

Required fields:
- …

Semantic key:
`UPPER_SNAKE` registry id for Vue d'ensemble / shared adapters (omit when not on Overview strip)

Permission:
Canonical RBAC permission gating display and IPC (`di.view`, `fin.view`, …)

Default roles:
Capability-based Overview defaults (not role name strings): Reliability | Storekeeper | Supervisor | General

Trend sense:
`up-good` | `up-bad` | `neutral` — delta interpretation on Overview VisualMetricCard

Default target:
Prior-horizon comparison only when persisted; never invent numeric SLA targets in UI

Stable band:
Change below which the trend reads "stable" (points for a % KPI, % of the previous value otherwise); the value lives in the KPI registry (`stableBelow`) and is copied here — never hard-coded in a screen

Displayed:
- …

Status:
Planned | Partial | Implemented
```

Optional follow-on blocks (when applicable):

```markdown
Derived metrics:
- …

Future dashboards:
- …

Reports:
- …

Audit:
- …

AI opportunities:
- …
```

---

# KPI-001

Nom:
Plan Adherence %

Module:
Work Orders

Description:
Percentage of planned work executed as originally planned (tasks and parts that remain on-plan vs total planned items).

Formula:
(Planned items completed as planned / Total planned items) × 100  
(Define “as planned” per entity: tasks with `origin=planned` and non-cancelled completion; parts with `origin=planned` and `consumption_status=used`.)

Inputs:
- work_order_tasks
- work_order_parts

Required fields:
- origin
- result_code
- consumption_status
- is_completed (tasks)

Displayed:
- WO Detail (Execution / Completion Summary)
- Dashboard Maintenance (future)
- Analytics (future)

Status:
Partial

Derived metrics:
- Parts unused count (`consumption_status=not_used`)
- Parts extra / execution-added count (`origin=execution_added`)
- Tasks added during intervention (`origin=execution_added`)
- Tasks cancelled (`result_code=cancelled`)

Future dashboards:
- Maintenance plan adherence by asset / crew / week
- Top unused-part reasons (from `WORK.PART_UNUSED_REASON`)

Reports:
- Plan vs actual WO packet
- Unused parts by reason code

Audit:
- Execution Log events for part used / not used / added; task added / completed / cancelled

AI opportunities:
- Suggest likely unused reason from historical asset/family patterns
- Flag chronic over-planning (high unused %) for PM template review

---

# KPI-002

Nom:
Labor Efficiency %

Module:
Work Orders

Description:
How efficiently planned labor hours were consumed during execution.

Formula:
(Planned hours / Actual hours) × 100 when Actual > 0; else —

Inputs:
- work_orders.expected_duration_hours
- work_orders.actual_duration_hours / active_labor_hours
- work_order_interveners.hours_worked

Required fields:
- expected_duration_hours
- actual_duration_hours (or sum of labor hours_worked)

Displayed:
- WO Detail (Execution workload block)
- Completion Summary
- Dashboard Maintenance (future)

Status:
Partial

Derived metrics:
- Time variance hours = Actual − Planned (signed)
- Cost variance % (labor + parts planned vs actual)

Cost variance inputs (Partial — not yet a first-class queryable KPI):
- `personnel_rate_cards.labor_rate` (active card: effective_from ≤ today)
- Snapshot on labor capture: `work_order_interveners.hourly_rate` (resolved from rate card or explicit override; null when missing)
- Planning estimate: `schedule_commitments.estimated_labor_cost` (= duration × active labor_rate)

Future dashboards:
- Efficiency distribution by WO type / urgency / crew
- Overrun heatmap by asset criticality

Reports:
- Labor variance export by period

Audit:
- Labor add events on Execution Log (when emitted)
- A person's correction of their own entry's start and end (audit `labor_corrected`, with the times before and after); the field app's timer records `started_at` / `ended_at` at the machine

AI opportunities:
- Predict expected duration from similar historical WOs
- Detect optimistic planning bias per planner

---

# KPI-003

Nom:
Downtime Variance (hours)

Module:
Work Orders

Description:
Difference between planned production downtime and actual downtime recorded on the WO.

Formula:
Actual downtime hours − Planned downtime hours  
(Actual = downtime segments + waiting hours as rolled up on the WO.)

Inputs:
- work_orders.planned_downtime_hours
- work_orders.downtime_hours
- work_orders.total_waiting_hours
- work_order_downtime_segments
- work_order_delay_segments (primary cause label)

Required fields:
- planned_downtime_hours
- downtime_hours / segment started_at + ended_at
- classification_code (Phase 2 taxonomy)
- delay_reason_id → WORK.DELAY_REASONS (cause)

Displayed:
- WO Detail (Stops / Completion Summary)
- OEE / downtime dashboards (future)

Status:
Partial

Derived metrics:
- Downtime by classification (mechanical / electrical / waiting_spare / …)
- Primary delay/downtime cause rate

Future dashboards:
- Downtime Pareto by classification and delay reason
- Planned vs actual downtime by line / plant

Reports:
- Downtime variance by asset and period

Audit:
- Execution Log downtime opened / closed

AI opportunities:
- Predict downtime class from symptom / failure mode
- Recommend buffer planned downtime for recurring jobs

---

# KPI-004

Nom:
Part Unused Rate %

Module:
Work Orders / Inventory

Description:
Share of planned parts that were marked not used, with coded reasons for analytics.

Formula:
(Parts with consumption_status = not_used / Parts with origin = planned) × 100

Inputs:
- work_order_parts
- reference_values (WORK.PART_UNUSED_REASON)

Required fields:
- origin
- consumption_status
- not_used_reason_id
- not_used_comment (required when reason code = other)

Displayed:
- Completion Summary
- Inventory / planning analytics (future)

Status:
Partial

Derived metrics:
- Unused reason distribution (inspection_ok, wrong_diagnosis, …)
- Replacement rate (not_used planned + execution_added substitute)
- Parts disposition completeness: pending planned lines must be Used|Not used before WO complete
- Zero-plan confirmation rate (`parts_actuals_confirmed` when planned count = 0)

Future dashboards:
- Unused reason treemap
- Planner accuracy by family
- WOs completed with “no parts used” attestation

Reports:
- Unused parts by reason and warehouse

Audit:
- Execution Log part_not_used with reason context
- Execution Log parts_none_confirmed when technician attests no consumption

AI opportunities:
- Reduce false reservations from chronic unused patterns
- Suggest BOM alternatives when part_unavailable dominates

Gate (completion):
- Planned lines > 0 → every planned line `consumption_status` ∈ {used, not_used}
- Planned lines = 0 → at least one used line OR `parts_actuals_confirmed = 1`

---

# KPI-005

Nom:
Average Purchase Lead Time

Module:
Inventory / Procurement

Description:
Mean observed lead time from PO order/approval date to goods receipt acceptance.

Formula:
AVG(actual_lead_time_days) over goods_receipt_lines in period

Inputs:
- goods_receipt_lines.actual_lead_time_days
- purchase_orders.ordered_at / approved_at / created_at
- goods_receipts.received_at

Required fields:
- actual_lead_time_days
- ordered_qty / received qty on GR lines

Displayed:
- Supplier scorecard
- Article purchase history

Status:
Partial

Derived metrics:
- Lead time variance vs promised / catalog lead_time_days
- On-time delivery % (OTIF)

---

# KPI-006

Nom:
Supplier OTIF %

Module:
Inventory / Procurement

Description:
Share of receipts delivered on or before the expected date (on-time in-full proxy using lead time and qty accuracy).

Formula:
(Receipt lines with actual_lead_time_days ≤ promised_lead_time_days AND delivery_accuracy ≥ 100%) / Receipt lines × 100

Inputs:
- goods_receipt_lines
- inventory_suppliers.default_lead_time_days / article source lead_time_days

Required fields:
- actual_lead_time_days
- ordered_qty, received_qty
- purchase_orders.expected_delivery_date (promise date; set at PO approval)

Displayed:
- Supplier scorecard dashboard

Status:
Planned

Derived metrics:
- Promise-based OTIF (goods_receipts.received_at vs purchase_orders.expected_delivery_date), available once approved POs carry a promise date

---

# KPI-007

Nom:
Supplier Delivery Accuracy %

Module:
Inventory / Procurement

Description:
Received quantity vs ordered quantity per receipt line.

Formula:
(received_qty / ordered_qty) × 100

Inputs:
- goods_receipt_lines.ordered_qty, received_qty

Required fields:
- ordered_qty
- received_qty

Displayed:
- Supplier scorecard
- Procurement analytics

Status:
Partial

Derived metrics:
- Supplier defect / receipt variance rate (|ordered − received| / ordered)

---

# KPI-008

Nom:
Purchase Cycle Time

Module:
Inventory / Procurement

Description:
Elapsed time from requisition creation to GR acceptance.

Formula:
AVG(GR.received_at − requisition.created_at) in days

Inputs:
- procurement_requisitions.created_at
- goods_receipts.received_at

Required fields:
- requisition_id linkage on PO
- received_at

Displayed:
- Procurement dashboard (future)

Status:
Planned

---

# KPI-009

Nom:
Average Procurement Cost

Module:
Inventory / Procurement

Description:
Average unit cost on purchased lines in period.

Formula:
SUM(ordered_qty × unit_price) / SUM(ordered_qty)

Inputs:
- purchase_order_lines.unit_price, ordered_qty
- inventory_supplier_prices

Required fields:
- unit_price on PO lines

Displayed:
- Purchase history, scorecard avg price
- Supplier article sources list (`last_price`, `avg_price`, `currency_label`)

Status:
Partial

Derived metrics:
- Price drift per source (last_price − avg_price) / avg_price
- Negotiated vs realised gap (unit_price_hint − last_price)
- Price spread across the suppliers of one article (MAX − MIN of last_price)

---

# KPI-010

Nom:
Emergency Purchases %

Module:
Inventory / Procurement

Description:
Share of requisitions/POs raised with Emergency priority.

Formula:
(requisitions with purchase_priority = EMERGENCY / all requisitions) × 100

Inputs:
- procurement_requisitions.purchase_priority

Required fields:
- purchase_priority

Displayed:
- Procurement dashboard

Status:
Partial

---

# KPI-011

Nom:
Critical Spare Availability %

Module:
Inventory

Description:
Share of critical-spare articles with available stock > 0.

Formula:
(critical spare articles with available_qty > 0 / critical spare articles) × 100

Inputs:
- articles.is_critical_spare
- stock_balances.available_qty

Required fields:
- is_critical_spare

Displayed:
- Inventory controls / procurement dashboard stockouts

Status:
Partial

---

# KPI-012

Nom:
Fill Rate %

Module:
Inventory / Work Orders

Description:
Share of WO part demand fulfilled from stock (reserved or issued) without shortage.

Formula:
(planned part lines with available/reserved ≥ planned / planned part lines) × 100

Inputs:
- work_order_parts
- stock_balances / stock_reservations

Required fields:
- quantity_planned, quantity_reserved, quantity_issued

Displayed:
- WO Material Readiness

Status:
Partial

---

# KPI-013

Nom:
Service Level %

Module:
Inventory

Description:
One minus stockout frequency over a period (articles reaching zero available).

Formula:
(1 − stockout_events / exposure_days) × 100 (tenant definition)

Inputs:
- stock_balances history / inventory_transactions exits to zero

Required fields:
- available_qty / movements

Displayed:
- Inventory analytics (future)

Status:
Planned

Derived metrics:
- Stockout frequency (count of zero-available events)

---

# KPI-014

Nom:
Inventory Turnover

Module:
Inventory

Description:
Cost of goods issued / average inventory value.

Formula:
COGS (issued) / AVG(inventory valuation)

Inputs:
- inventory_transactions (issues)
- article_cost_profiles / valuation

Required fields:
- standard_unit_cost or valuation method
- issue movements

Displayed:
- Inventory analytics (future)

Status:
Planned

---

# KPI-015

Nom:
Average Repairable Turnaround

Module:
Inventory / Repairables

Description:
Mean days a repairable spends at the vendor, measured from dispatch to physical return.

Formula:
AVG(returned_at − sent_at) over repairable_orders in RETURNED_FROM_REPAIR or CLOSED

Inputs:
- repairable_orders.sent_at (stamped on SENT_FOR_REPAIR)
- repairable_orders.returned_at (stamped on RETURNED_FROM_REPAIR, preserved through CLOSED)

Required fields:
- sent_at
- returned_at
- repair_cost (cost view / repair-vs-replace)

Displayed:
- Repairable order detail (history stats)
- Article repairable history

Status:
Implemented

Derived metrics:
- Repair count per article
- Average repair cost per article
- Vendor turnaround comparison (via repairable_orders.vendor_supplier_id)

Audit:
- Lifecycle trail in inventory_state_events (entity_type `repairable_order`)

Note:
Orders created before migration `m20260731_000136` have no `sent_at` / `returned_at`; they are excluded from the average rather than estimated from `created_at` / `updated_at`.

---

# KPI-016

Nom:
Open Procurement Value

Module:
Inventory / Procurement

Description:
Sum of open PO line value (ordered − received) × unit_price.

Formula:
SUM((ordered_qty − received_qty) × unit_price) over open POs, counting priced lines only

Inputs:
- purchase_orders.status
- purchase_order_lines.ordered_qty, received_qty, unit_price

Required fields:
- unit_price on PO lines (still optional in schema, so coverage is incomplete)

Displayed:
- Purchase order detail (grand_total + grand_total_partial)
- Procurement dashboard (not yet aggregated)

Status:
Partial

Derived metrics:
- Remaining quantity per line (`remaining_qty`)
- Priced-coverage flag (`grand_total_partial`) so an understated total is never shown as exact

Note:
`grand_total` is null when no line is priced and `grand_total_partial` is true whenever at least one line lacks `unit_price`. Never present the value as a complete PO value while the flag is set.

---

# KPI-017

Nom:
Reservation Fulfillment %

Module:
Inventory

Description:
Share of reserved quantity that was issued.

Formula:
SUM(quantity_issued) / SUM(quantity_reserved) × 100

Inputs:
- stock_reservations

Required fields:
- quantity_reserved, quantity_issued

Displayed:
- Article reservation visibility / analytics

Status:
Partial

---

# KPI-018

Nom:
Material Readiness %

Module:
Work Orders / Inventory

Description:
Share of planned WO part lines that are stock-ready (available or reserved) before marking WO Ready.

Formula:
(ready part lines / planned part lines) × 100 per WO; fleet average over period

Inputs:
- work_order_parts
- stock_balances / reservations
- evaluate_wo_readiness material_readiness rule

Required fields:
- quantity_planned, quantity_reserved, article_id

Displayed:
- WO readiness checklist
- Planning panel shortage strip

Status:
Partial

Derived metrics:
- Reserved %
- Missing parts count
- Expected arrival = MIN(purchase_orders.expected_delivery_date) across open WO-linked POs

Note:
Expected arrival reads the promised delivery date only. POs approved before migration `m20260731_000136` have no promise date and are excluded, so `expected_arrival` is null rather than an order date presented as an arrival date.

---

# KPI-019

Nom:
Late PO %

Module:
Inventory / Procurement

Description:
Share of open purchase orders whose promised delivery date has passed without full receipt.

Formula:
(open POs with expected_delivery_date < now / open POs with an expected_delivery_date) × 100

Inputs:
- purchase_orders.status, expected_delivery_date
- goods_receipts.received_at

Required fields:
- purchase_orders.expected_delivery_date

Displayed:
- Procurement dashboard `overdue_pos` (currently hardcoded to 0 — not yet wired to this formula)
- Purchase order detail (promise date)

Status:
Partial

Derived metrics:
- Days late per PO (now − expected_delivery_date)
- Late PO value at risk (late POs × remaining line value, KPI-016)
- Late POs blocking WO readiness (KPI-018)

Future dashboards:
- Overdue procurement by supplier and by buyer

AI opportunities:
- Predict slippage before the promise date from supplier lead-time history (KPI-006)

Note:
The promise date is derived at approval from COALESCE(max supplier article source lead time, supplier default lead time, 7 days) and is never overwritten once set. POs approved before migration `m20260731_000136` carry no promise date and are excluded from both numerator and denominator.

---

# KPI-020

Nom:
Supplier Risk Distribution

Module:
Inventory / Procurement

Description:
Split of active suppliers across LOW / MEDIUM / HIGH risk, derived from delivery performance rather than declared status.

Formula:
Count of suppliers per risk_level, where risk_level is classified from on-time delivery %, rejected %, and actual vs promised lead time

Inputs:
- goods_receipt_lines.actual_lead_time_days, accepted_qty, rejected_qty
- inventory_suppliers.default_lead_time_days
- purchase_orders.expected_delivery_date

Required fields:
- actual_lead_time_days
- rejected_qty
- default_lead_time_days

Displayed:
- Supplier scorecard (`risk_level`)
- Supplier article sources list (`risk_level`)

Status:
Partial

Derived metrics:
- Spend concentration on HIGH-risk suppliers
- Single-sourced critical spares served by a HIGH-risk supplier

Note:
Risk is computed on the fly from the scorecard inputs; it is not persisted, so historical risk trend is not yet queryable. Suppliers with no receipt history classify as LOW by absence of evidence, not by measured performance.

---

# KPI-021

Nom:
Repair vs Replace Ratio

Module:
Inventory / Repairables

Description:
Repair cost of a repairable item as a share of the cost of replacing the same quantity, against the tenant decision threshold.

Formula:
repair_cost / (valuation unit cost × quantity), compared to `procurement.repair_replace_ratio` (default 0.85)

Inputs:
- repairable_orders.repair_cost (falls back to the article's historical average)
- inventory_valuation_policies via `valuation::evaluate_unit_cost`
- app_settings key `procurement.repair_replace_ratio`

Required fields:
- repairable_orders.repair_cost
- an active valuation policy resolving a non-zero unit cost

Displayed:
- Repairable order detail (repair_vs_replace)

Status:
Partial

Derived metrics:
- Cumulative repair spend vs replacement cost per article (repeat-repair detection)
- Share of repairs approved above the threshold

Audit:
- Recommendation is advisory: it does not gate the SCRAPPED / CLOSED transitions

AI opportunities:
- Recommend scrapping chronically repaired serials from repair count and turnaround history (KPI-015)

Note:
Recommendation is one of REPAIR | REPLACE | REVIEW | INSUFFICIENT_DATA. REVIEW is returned when the ratio sits within 0.05 of the threshold, when the repair cost is an average of past repairs rather than this order's actual cost, or when the valuation is provisional. INSUFFICIENT_DATA is returned when either side of the ratio is unavailable — no estimate is invented.

---

# KPI-022

Nom:
Supplier Sourcing Composite Rating

Module:
Inventory / Procurement

Description:
Relative 1–5 rating of every active source of one article, combining realised price, lead time and supplier risk. Supports the preferred-source decision when an article has more than one supplier.

Formula:
Rank each active source ascending on effective price (COALESCE(last_price, unit_price_hint)), lead_time_days and risk_level (LOW<MEDIUM<HIGH); sources missing a criterion take the last rank for it. Average the three ranks, then map linearly onto 5 (best average) … 1 (worst average). All sources rate 5 when there is no spread.

Inputs:
- inventory_supplier_article_sources.lead_time_days, unit_price_hint, is_active
- purchase_order_lines.unit_price (via `last_price` enrichment)
- supplier `risk_level` (KPI-020)

Required fields:
- lead_time_days
- last_price or unit_price_hint
- risk_level

Displayed:
- Article detail supplier comparison card (rating + set-preferred action)

Status:
Partial

Derived metrics:
- Preferred-source alignment: share of articles whose `is_preferred` source is also the top-rated one
- Single-sourced article count (articles with fewer than 2 active sources)
- Savings opportunity: (preferred source price − best-rated source price) × annual consumption

Future dashboards:
- Sourcing quality by article family and by criticality

AI opportunities:
- Recommend preferred-source changes when the rating gap persists across several purchase cycles

Note:
The rating is relative within one article's candidate set, not an absolute supplier score — it cannot be compared across articles. It is computed for display and is not persisted, so rating history is not queryable. Weighting is currently equal across the three criteria; a tenant-configurable weighting is not yet implemented.

---

# KPI-023

Nom:
Procurement Operational Alerts Coverage

Module:
Inventory / Procurement

Description:
Count of actionable procurement alerts by kind (critical stock, late PO, high-risk supplier, overdue repairable) surfaced on the procurement dashboard.

Formula:
Top N alerts per kind where:
- CRITICAL_STOCK: critical spare available_qty ≤ min_stock
- LATE_PO: PO status ∈ {APPROVED, PARTIALLY_RECEIVED} and expected_delivery_date < now
- SUPPLIER_DELAY: supplier scorecard risk_level = HIGH
- REPAIRABLE_OVERDUE: status = SENT_FOR_REPAIR and sent_at + lead SLA < now

Inputs:
- articles.is_critical_spare, min_stock, stock_balances.available_qty
- purchase_orders.expected_delivery_date, status
- inventory_suppliers + goods_receipt_lines (scorecard risk)
- repairable_orders.sent_at, status, vendor lead / article.lead_time_days

Required fields:
- expected_delivery_date on open POs
- sent_at on SENT_FOR_REPAIR repairables

Displayed:
- ProcurementAlertCards on procurement dashboard
- KPI strip receiving_today_count / active_suppliers_count

Status:
Partial

Derived metrics:
- Alert aging (days open)
- Share of late POs that block WO material readiness (KPI-018)

---

# KPI-024

Nom:
Article Monthly Consumption

Module:
Inventory

Description:
Issued quantity of an article per calendar month (ISSUE / ADJUST_OUT movements) for consumption trend analysis and replenishment intelligence.

Formula:
SUM(ABS(quantity)) GROUP BY year-month WHERE movement_type ∈ {ISSUE, ADJUST_OUT}

Inputs:
- inventory_transactions.quantity, movement_type, performed_at, article_id

Required fields:
- inventory_transactions.performed_at
- inventory_transactions.movement_type

Displayed:
- ArticleConsumptionChart on article detail (reservations view)

Status:
Partial

Derived metrics:
- 12-month moving average consumption
- Seasonality index (month vs 12-month average)

AI opportunities:
- Forecast reorder qty from consumption trend + lead time

---

# KPI-025

Nom:
PM BOM Parts Readiness

Module:
Preventive Maintenance / Planning

Description:
Share of PM occurrences that are material-ready for scheduling based on required_parts_json versus committed stock reservations / available stock. Today list_pm_planning_readiness only stubs missing_parts when required_parts_json is non-empty — it does not evaluate actual stock or reservations.

Formula:
(Occurrences with no missing_parts blocker / Occurrences with declared required parts) × 100
— not implemented; readiness currently flags any non-empty required_parts_json as blocked.

Inputs:
- pm_plan_versions.required_parts_json
- stock reservations / balances linked to planned PM demand (not yet wired)

Required fields:
- required_parts_json structure with article identifiers and quantities
- planning reservation contract for PM demand (missing)

Displayed:
- PM planning readiness projection blockers (`missing_parts`)

Status:
Planned

Derived metrics:
- Parts shortage qty by PM plan
- PM occurrences blocked solely by parts vs multi-blocker

Note:
Do not report Ready for parts until reservation/stock evaluation replaces the stub in `list_pm_planning_readiness`.

---

# KPI-026

Nom:
DI Conversion Rate

Module:
Intervention Requests (DI)

Description:
Share of closed DIs that resulted in a Work Order (disposition converted_to_wo).

Formula:
(COUNT closed WHERE disposition_code = 'converted_to_wo' / COUNT closed) × 100

Inputs:
- intervention_requests.status
- intervention_requests.disposition_code
- intervention_requests.converted_to_wo_id

Required fields:
- status = 'closed'
- disposition_code
- converted_to_wo_id when disposition is converted_to_wo

Displayed:
- DI dashboard conversion KPI
- DI stats payload

Status:
Partial

Derived metrics:
- Absolute converted count
- Conversion rate excluding disposition = 'duplicate'

---

# KPI-027

Nom:
DI Reject Rate

Module:
Intervention Requests (DI)

Description:
Share of closed DIs dispositioned as invalid requests.

Formula:
(COUNT closed WHERE disposition_code = 'rejected_invalid' / COUNT closed) × 100

Inputs:
- intervention_requests.status
- intervention_requests.disposition_code

Required fields:
- status = 'closed'
- disposition_code

Displayed:
- DI dashboard reject KPI

Status:
Partial

---

# KPI-028

Nom:
DI Duplicate Rate

Module:
Intervention Requests (DI)

Description:
Share of closed DIs marked as duplicates of another request.

Formula:
(COUNT closed WHERE disposition_code = 'duplicate' / COUNT closed) × 100

Inputs:
- intervention_requests.status
- intervention_requests.disposition_code
- intervention_requests.related_di_id

Required fields:
- status = 'closed'
- disposition_code = 'duplicate'
- related_di_id (mandatory for this disposition)

Displayed:
- DI dashboard duplicate KPI

Status:
Partial

Derived metrics:
- Linked survivor DI code via related_di_id

---

# KPI-029

Nom:
DI Cancel Rate

Module:
Intervention Requests (DI)

Description:
Share of closed DIs cancelled by requester or planner.

Formula:
(COUNT closed WHERE disposition_code IN ('cancelled_by_requester','cancelled_by_planner') / COUNT closed) × 100

Inputs:
- intervention_requests.status
- intervention_requests.disposition_code

Required fields:
- status = 'closed'
- disposition_code

Displayed:
- DI dashboard cancel KPI

Status:
Partial

Note:
Cancelled-by-requester may be excluded from SLA breach blame in product policy (document when SLA stats implement the exclusion).

---

# KPI-030

Nom:
DI No-Work Rate

Module:
Intervention Requests (DI)

Description:
Share of closed DIs that required no maintenance work order (no work, solved immediately, or information only).

Formula:
(COUNT closed WHERE disposition_code IN ('no_work_required','solved_immediately','information_only') / COUNT closed) × 100

Inputs:
- intervention_requests.status
- intervention_requests.disposition_code

Required fields:
- status = 'closed'
- disposition_code

Displayed:
- DI dashboard no-work KPI

Status:
Partial

---

# KPI-031

Nom:
DI Open Backlog by Status

Module:
Intervention Requests (DI)

Description:
Count of non-closed DIs grouped by process status for queue management.

Formula:
COUNT WHERE status != 'closed' GROUP BY status

Inputs:
- intervention_requests.status

Required fields:
- status

Displayed:
- DI dashboard backlog / Kanban counters

Status:
Partial

---

# KPI-032

Nom:
Emergency Reassign Ratio

Module:
Work Orders / Planning

Description:
Share of schedule-committed work orders that received an emergency reassignment (shop-floor override that skips Planning capacity/lock/double-booking gates) within a period. Measures how often the plant bypasses the gated scheduler for night/emergency dispatch.

Formula:
(COUNT distinct WO with at least one `emergency_reassigned` event in period
 / COUNT distinct WO with an active or historical `schedule_commitments` row for source_type=work_order overlapping the period)
 × 100

Inputs:
- WO change / action events with action = `emergency_reassigned` (and override_reason in details)
- `schedule_commitments` where source_type = 'work_order'
- Optional: `schedule_change_log` with reason_code = `emergency_reassign`

Required fields:
- Event action code `emergency_reassigned` persisted on emergency reassign
- `work_orders.assigned_team_id` / `primary_responsible_id` after rename
- `schedule_commitments.source_type`, `source_id`, `frozen_at` (frozen WOs must use Planning break-in, not emergency)

Displayed:
- Not yet (no dashboard tile this pass)

Status:
Partial

Derived metrics:
- Emergency reassigns without a prior commitment (dispatch-before-board)
- Frozen-block rejection count (attempts that must use break-in)

Future dashboards:
- Weekly emergency vs board-committed assignment mix by crew
- Night-shift emergency density

Reports:
- Emergency reassign audit export (actor, reason, before/after crew/person)

Audit:
- WO event `emergency_reassigned` + change-log details_json with override_reason
- Planning `schedule_change_log` reason_code `emergency_reassign` when a commitment assignee is updated

AI opportunities:
- Flag crews with chronic emergency reassign rates vs capacity gaps

---

# KPI-033

Nom:
Mean Time Between Failures (MTBF)

Module:
Reliability / RAMS & Analytics

Description:
Fleet hours per unplanned failure. One live calculation, `reliability/study/fleet_kpis.rs` (`fleet_kpis(db, &FleetScope)`), feeds the RAMS home, the Analytique hub and the Vue d'ensemble cards (L2-10 / L2-11), so the same window and site give the same number everywhere. Every unplanned failure (`failure_events.is_planned = 0`) counts, whatever its coding — no mode or cause "not determined" only lower the data quality (CMMS Advisor ruling 2026-11-05). The decision is made live from the record (`compute::counts_in_mtbf`), never from the stored `eligible_flags_json` flag, which is kept as provenance only. Non-repairable equipment report MTTF on their KPI snapshots (same ratio, `reliability_kpi_snapshots.mttf`).

Formula:
Fleet_MTBF = Σ T / number of unplanned failures of the scope, over [now − window, now] (RAMS: the chosen months; Analytique: 7 / 30 / 90 days or 12 months, default 12 months; Vue d'ensemble: 12 months).
- T per equipment = its observed part of the window (`reliability/study/observation.rs`, one rule for the fleet, class and equipment figures and for the equipment source of a system model). It starts at the latest of: the window start, the commissioning date, and the first trace in Maintafox (the earliest of the equipment's creation and of its failures, work starts, requests, imported history, run-hour logs and meter readings, each at the time it happened; an event in the future or before the commissioning date is not a trace). It ends at the window end or at the decommissioning. Equipment with no trace has no hours. Nothing is written on the equipment.
- When the first trace is itself an unplanned failure, that failure starts the clock: it is left out of the MTBF only (`mtbf_excluded_opening`) and stays in the number of failures, the downtime and the MTTR. The card gives the hours and the failures it divided.
- Minimum observed: an equipment observed for under 90 days has no MTBF / MTTR / A_o of its own (its place says "available from <date>"); its hours and failures still count in the fleet. A fleet or class needs at least one equipment observed for 90 days. The card says how many equipment were observed for only part of the period.
- T is operating hours when the equipment's meter / runtime log / operating schedule covers ≥ 95 % of its observed window, calendar hours otherwise. The card states the mix ("heures de marche : N équipements / calendrier : M").
- Failures are counted only inside their equipment's service period; those outside it, and those without a readable date, are left out and shown ("N exclus : …").
- Windows under 90 days give counts only: no MTBF / MTTR / A_o ("période trop courte pour le MTBF").
- Never an average of per-asset MTBF values.
- 12 months = now minus 12 calendar months on every screen (RAMS home, Analytique, Vue d'ensemble).
- Proposed FMECA failure rate λp = 1 / MTBF of the equipment over the last 12 months (`rcm_loop::fmeca_criticality_evidence`); none is proposed without an MTBF. A rate already on the FMECA row is never replaced by the proposal.
- "MTBF before" of a new study decision (`study::decisions::baseline_of`): hours of the observed part of the study period, in the study's time base, over the failures of the study in it (failures of unknown age included, the one that starts the clock not), for all the equipment of the study. None under 90 days observed. It is stored with the decision; decisions recorded before 0.9.5 keep theirs.
- Pooled repair time of a study (system model, `load_source_data`): every repair of the study's equipment counts, but none is given when no equipment of the study was observed for 90 days.
A reliability study is a life analysis by failure mode: its default record selection leaves out failures with no mode (decided live from the record; "cause non déterminée" stays in when it has a mode: since #417 the close-out may keep the observed failure mode and effect with an undetermined cause, only the cause and the mechanism are left empty; records saved before #417 with an undetermined cause have no mode and stay out by default), the analyst can include them, so a study's MTBF can differ from the fleet MTBF.
Stored KPI snapshots (`reliability_kpi_snapshots`, `reliability/compute.rs`) count the same failures (every unplanned one) but keep their own exposure basis, without the observed period. They stay stored as they are and feed only the snapshot count and the sample-size score. No screen, report or export prints their MTBF, MTTR or availability: the monthly report (12 months ending with the month), the reliability export and the availability of the equipment history (last 12 months) use the live calculation, and say from when a figure will be available for an equipment followed for less than 90 days. The trend series built from the snapshots, which no screen showed, is removed: old snapshots cannot be worked out again with the observed period.

Inputs:
- `failure_events` (unplanned, dated by COALESCE(failed_at, detected_at, created_at))
- `equipment` (class, org node incl. descendants, commissioning / decommissioning dates, creation date)
- First traces: `work_orders`, `intervention_requests`, `wo_history_records`, `runtime_exposure_logs`, `asset_meter_readings`
- Run-hour data (`study::clock`: meter, runtime log, operating schedule)
- Real failures only ("vraie panne", F4, migration 304): a closed work order raises its failure record only when `work_orders.is_failure` makes it one (`wo::types::effective_is_failure`: corrective nature, not declared "pas une vraie panne" at the close or by `set_work_order_failure_flag`; undecided = failure; a work order whose failure record exists stays a failure, `wo::types::stored_failure_sql`). Back-filled closed work orders keep their records, so past figures do not move.

Required fields:
- `failure_events.is_planned`, `failed_at` / `detected_at` / `created_at`, `equipment_id`
- equipment hours basis

Trend sense:
up-good

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- RAMS home; Analytique hub reliability card (vs the previous window of the same length); Vue d'ensemble (12 months vs the 12 months before). Each card states its window and hours basis.

Status:
Partial

---

# KPI-034

Nom:
Mean Time To Repair (MTTR)

Module:
Reliability / RAMS & Analytics

Description:
Mean time to restore (EN 13306), live calculation `study::fleet_kpis` (same scope as KPI-033). For a failure raised from a work order `failed_at` is the work start (or the dépannage breakdown) and `restored_at` the return to service (RAMS G5, `reliability::queries::restore_time`): the first verification that passed with the return to service confirmed, else the end of the last closed downtime segment (a full stop before a partial one), else the work end, each only between the failure and the close; the work-order close only as a last resort, tagged `restored_at_source = close` and counted (`restore_close_fallback_count`) so a card can say how many MTTRs still run to the close. Migration 301 re-derived the rows that carried the close; each PC works the derived times out again from the synchronised work order wherever its restore inputs change (close, reopen, completion, verification, a downtime segment closed by hand or when the last padlock is verified removed, downtime-segment repair, and the arrival by sync of the record, a downtime segment, a verification or the work order), so PCs agree; the re-derived value is not sent, since every PC computes it. A time typed by a person (`recorded`) is kept. Imported records: failure → back in service. Mean repair person-hours (Σ of the interveners' hours worked) is a separate, separately labelled figure on the RAMS home.

Formula:
MTTR_hours = mean(restored_at − failed_at) over the unplanned failures of the scope that have both times in the right order; the others are left out and shown ("N exclus : heure de panne manquante / heure de remise en service manquante / remise en service avant la panne"). Not given for windows under 90 days, nor under 90 days observed (KPI-033).
KPI snapshots keep their own MTTR (Σ active repair hours / repairs); no screen or report prints it.

Inputs:
- `failure_events.failed_at`, `restored_at`
- Real failures only ("vraie panne", F4, migration 304): a closed work order raises its failure record only when `work_orders.is_failure` makes it one (`wo::types::effective_is_failure`: corrective nature, not declared "pas une vraie panne" at the close or by `set_work_order_failure_flag`; undecided = failure; a work order whose failure record exists stays a failure, `wo::types::stored_failure_sql`). Back-filled closed work orders keep their records, so past figures do not move.

Required fields:
- failure and back-in-service times

Trend sense:
up-bad

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Deep RAMS KPI snapshots; planned Executive Dashboards (M1)

Status:
Partial

---

# KPI-035

Nom:
Operational Availability % (A_o)

Module:
Reliability / RAMS & Analytics

Description:
Operational availability A_o (PRD §6.10.2, MIL-HDBK-911 aligned): uptime over uptime plus all downtime, where downtime is the wall-clock equipment-down time of eligible failures and therefore already includes waiting / logistics / administrative delay incurred while down. `t_exp_hours` is governed operating exposure, i.e. uptime, so downtime is added to the denominator — it is never subtracted from exposure (the pre-v2 formula `(t_exp − downtime) / t_exp` double-counted it).

KPI snapshots also store a person-hours availability alongside (not under this id): t_exp / (t_exp + Σ active_repair_hours), stored as `availability_inherent` (repair person-hours, not elapsed repair time; not the fleet A_i below).

Formula:
Fleet (RAMS home, Analytique, Vue d'ensemble; live `study::fleet_kpis`): A_o = MTBF / (MTBF + MTTR) with KPI-033 and KPI-034 above (decision L2-11: A_o uses the restore MTTR). With the MTTR ending at the return to service (KPI-034, RAMS G5) this is IEC 61703 operational availability for corrective downtime, mean up time / (mean up time + mean down time). The down time starts at the recorded failure time: the breakdown of a dépannage, the work start of another work order (the wait from the stop to the work start of such a work order is not in it, so A_o is then an upper bound). Preventive downtime is not in the failure records. Alongside it (RAMS G4): A_i = MTBF / (MTBF + MRT), MRT = mean of (time to restore − logistic and administrative delay inside it, ≥ 0), the delay being, for a record raised from a work order, its `prerequisite` holds clipped to failure → return to service (overlapping holds not merged; a `pause` and fault localisation stay in, so this is the corrective maintenance time less logistic and administrative delay, IEC 60050-192), and for any other record its `waiting_hours` — `availability_inherent`, `mean_repair_time_hours`. Not given for windows under 90 days, nor under 90 days observed (KPI-033).
KPI snapshots (`reliability/compute.rs`, stored only, not printed): A_o = t_exp_hours / (t_exp_hours + downtime_hours); A_i = t_exp_hours / (t_exp_hours + active_repair_hours).

Inputs:
- Exposure hours and downtime hours used by `reliability/compute.rs` (`algorithm_version = reliability_kpi_v3`; v3 counts every unplanned failure)
- `reliability_kpi_snapshots.availability_operational` (also written to `availability` for existing consumers)
- `reliability_kpi_snapshots.availability_inherent`
- Real failures only ("vraie panne", F4, migration 304): a closed work order raises its failure record only when `work_orders.is_failure` makes it one (`wo::types::effective_is_failure`: corrective nature, not declared "pas une vraie panne" at the close or by `set_work_order_failure_flag`; undecided = failure; a work order whose failure record exists stays a failure, `wo::types::stored_failure_sql`). Back-filled closed work orders keep their records, so past figures do not move.

Required fields:
- `t_exp_hours`, downtime hours, active repair hours
- `reliability_kpi_snapshots.availability_operational`, `availability_inherent`, `exposure_hours`, `downtime_hours_total`

Trend sense:
up-good

Stable band:
±0.1 pt (percentage points) — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Deep RAMS KPI snapshots; planned Executive Dashboards (M1)

Status:
Partial

---

# KPI-036

Nom:
PM Adherence (Compliance) Rate

Module:
Preventive Maintenance / RAMS & Analytics

Description:
Share of PM occurrences completed on or before due within a horizon (or complementary overdue ratio from due-queue metrics). Hub executive KPI for planners and managers.

Formula:
PM_adherence_% = (COUNT occurrences completed on/before due in horizon
 / COUNT occurrences that were due in horizon) × 100
(Interim Partial: may surface overdue / due-today / next-7d counts from `get_pm_due_metrics` until on-time completion fields are queryable end-to-end)
The SMRP compliance figure (`pm::compliance`): work done inside its tolerance window ÷ occurrences whose outcome is known. Inside and outside are calendar days of this PC (`pm::due_day`): the window closes at the end of its last day. A meter window with a known reading decides first. Work counts on the day it ended: the work order's actual end, else the day it is recorded; the result stored with it is not judged again. Finished work of an order not yet closed is judged at once on the order's actual end (a meter window on the meter's reading), and the closing stores that result; without an actual end it waits for the closing.

Inputs:
- `pm_occurrences.due_at`, `status`, completion timestamps
- `get_pm_due_metrics` buckets

Required fields:
- `pm_occurrences.due_at`, `status`, completion / closed timestamps

Trend sense:
up-good

Stable band:
±0.5 pt (percentage points) — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Executive Dashboards PM pipeline stacked bar (overdue / due today / next 7d counts); not a completion % until on-time fields are queryable

Status:
Partial

---

# KPI-037

Nom:
Maintenance Cost (period)

Module:
Work Orders / Finance / RAMS & Analytics

Description:
Sum of maintenance costs over a selected horizon, breakable by equipment and org node for cost distribution analytics.

Formula:
SUM(work_order / budget cost lines in period)
(Group by equipment_id or org_node_id for breakdowns)

Inputs:
- WO actual / plan cost fields
- Budget variance / cost center lines where applicable

Required fields:
- Queryable cost amounts on closed or costed WOs (and/or budget actuals)
- Equipment and org foreign keys for breakdowns

Displayed:
- Executive Dashboards (`/analytics/dashboards`) — closed WO `total_cost` on the fleet health strip and per-asset in the bad-actor table; org-scoped via WO `entity_id`
- ~~Vue d'ensemble Overview strip (`TOTAL_COST`)~~ — **removed 2026-10**: it summed closed WO
  `total_cost` instead of the finance settlement flow (`finance::settlement`); the home page shows
  no cost figure until one reads the settled actuals.

Semantic key:
— (`TOTAL_COST` removed from the Overview strip)

Permission:
`fin.view` (Executive Dashboards)

Default roles:
—

Trend sense:
up-bad

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Default target:
Prior 30-day horizon total (not a numeric budget target)

Status:
Partial

---

## Overview strip (Vue d'ensemble)

Home Overview metric cards are driven by **semantic keys** persisted in `user_analytics_dashboard_layouts.overview_kpis` (namespaced beside Executive `widgets`). Missing `overview_kpis` → capability-based defaults below. Values are computed SSOT in Rust (`get_overview_kpis`); frontend does not recompute formulas.

| Semantic key | Catalog | Permission | Trend | Default roles |
|---|---|---|---|---|
| `DI_OPEN` | KPI-038 | `di.view` | up-bad | Supervisor, General |
| `OT_IN_PROGRESS` | KPI-039 | `ot.view` | up-bad | Storekeeper, General |
| `OT_OVERDUE` | KPI-040 | `ot.view` | up-bad | Supervisor, General |
| `MTTR` | KPI-034 | `rep.view` | up-bad | — |
| `PM_COMPLIANCE` | KPI-036 | `pm.view` | up-good | Supervisor |
| `PM_DUE_TODAY` | KPI-041 | `pm.view` | neutral | General |
| `MAINT_BACKLOG` | KPI-042 | `ot.view` | up-bad | — |
| `AVAILABILITY` | KPI-035 | `rep.view` | up-good | Reliability, Supervisor |
| `MTBF` | KPI-033 | `rep.view` | up-good | Reliability |
| `CRITICAL_DOWN` | KPI-043 | `eq.view` | up-bad | — |
| `DATA_QUALITY` | KPI-044 | `rep.view` | up-good | Reliability |
| `STOCK_OUT` | KPI-045 | `inv.view` | up-bad | Storekeeper |
| `REORDER_ALERT` | KPI-046 | `inv.view` | up-bad | Storekeeper |

**Role default sets (first match):**

1. **Reliability** (`ram.view` or `rep.view`): MTBF, AVAILABILITY, DATA_QUALITY
2. **Storekeeper** (`inv.view`, not supervisor/reliability): STOCK_OUT, REORDER_ALERT, OT_IN_PROGRESS
3. **Supervisor** (`di.review` or `ot.close`): DI_OPEN, OT_OVERDUE, PM_COMPLIANCE, AVAILABILITY
4. **General** (else): DI_OPEN, OT_IN_PROGRESS, OT_OVERDUE, PM_DUE_TODAY (permission-filtered)

Drill targets: operational modules (`/requests`, `/work-orders`, `/pm`, `/inventory`, …) and Deep RAMS under `/analytics/rams/*` for fleet metrics.

---

# KPI-038

Nom:
Open Intervention Requests (DI)

Module:
Intervention Requests / Overview

Description:
Count of DIs in non-terminal operational states (open pipeline).

Formula:
COUNT intervention_requests WHERE status NOT IN (rejected, converted, closed non-executable, archived)

Inputs:
- `intervention_requests.status`, `created_at`

Required fields:
- DI status, created_at

Semantic key:
`DI_OPEN`

Permission:
`di.view`

Default roles:
Supervisor, General

Trend sense:
up-bad

Default target:
Count 7 days ago (same status filter)

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Vue d'ensemble Overview strip (`VisualMetricCard`)

Status:
Implemented

---

# KPI-039

Nom:
Work Orders In Progress

Module:
Work Orders / Overview

Description:
Count of WOs actively in execution (`in_progress` status only — not all open WOs).

Formula:
COUNT work_orders WHERE status.code = 'in_progress'

Inputs:
- `work_orders.status_id` → `work_order_statuses.code`

Required fields:
- WO status reference

Semantic key:
`OT_IN_PROGRESS`

Permission:
`ot.view`

Default roles:
Storekeeper, General

Trend sense:
up-bad

Default target:
Count with same filter at prior horizon (7d)

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Vue d'ensemble Overview strip

Status:
Implemented

---

# KPI-040

Nom:
Overdue Work Orders

Module:
Work Orders / Overview

Description:
Count of work orders whose work is still ahead and whose due day is past (late from the next day, on the PC's days). **WO-only** — not combined DI+PM overdue.

Formula:
COUNT work_orders WHERE status in the open statuses AND due day < today. Due day: the last day on time of the plan date the order was made from (`pm::due_day`, tolerance included, cancelled occurrences ignored); else the local day of `planned_end`, or of `planned_start` without one. One rule (`wo::backlog::wo_late_sql`) for the lists, the counts, the trend and the `wo_overdue` notification.

Inputs:
- `work_orders.planned_end`, `planned_start`, status
- `pm_occurrences.due_at`, `window_end_at` of the linked plan date

Required fields:
- status_id (an order with no plan date and no planned date is never overdue)

Semantic key:
`OT_OVERDUE`

Permission:
`ot.view`

Default roles:
Supervisor, General

Trend sense:
up-bad

Default target:
Same query with prior-window proxy (7d)

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Vue d'ensemble Overview strip
- Home « À traiter maintenant » block (2026-12): the home panels' own figure, `get_home_supervision.work_orders.overdue` for a supervisor, else the user's `get_home_my_work.work_orders.overdue` ("Mes OT en retard")
- Home « Mes OT » « Aujourd'hui » (`get_home_my_work.work_orders.today`): the planned window includes today, or an open order from a plan date has no planned start and its due day (`pm::due_day`) is today or earlier. Once that due day is late it counts as overdue instead
- Home « Mes MP » « Dues sous 7 jours » (`get_home_my_work.pm.due_next_7_days`): pending occurrences of the user's orders, not overdue, due today or in the 7 days after

Status:
Implemented

---

# KPI-041

Nom:
PM Due Today

Module:
Preventive Maintenance / Overview

Description:
Open PM occurrences due today.

Formula:
COUNT pm_occurrences WHERE status NOT IN ('completed','cancelled','missed') AND due day = today
Due day and today follow the PM due-day rule (KPI-060).

Inputs:
- `pm_occurrences.due_at`, `status`

Required fields:
- due_at, status

Semantic key:
`PM_DUE_TODAY`

Permission:
`pm.view`

Default roles:
General

Trend sense:
neutral (D15: only overdue is red)

Default target:
Prior-day bucket proxy

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Vue d'ensemble Overview strip

Status:
Implemented

---

# KPI-042

Nom:
Maintenance Backlog (planned hours)

Module:
Work Orders / Planning / Overview

Description:
Sum of planned/expected labor hours on open (non-terminal) work orders — backlog pressure proxy.

Formula:
SUM(expected_duration_hours) on open WOs

Inputs:
- `work_orders.expected_duration_hours`, status

Required fields:
- expected_duration_hours (Partial when many WOs lack plan hours)

Semantic key:
`MAINT_BACKLOG`

Permission:
`ot.view`

Default roles:
—

Trend sense:
up-bad

Default target:
Prior horizon sum (7d)

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Vue d'ensemble Overview strip (when enabled in Personnaliser)

Status:
Partial

---

# KPI-043

Nom:
Critical Equipment Down

Module:
Assets / Overview

Description:
Count of the equipment at the most critical level that is down: by its status, or because a breakdown keeps the machine stopped. The equipment status never changes by itself. An equipment counts once, whatever its number of orders.

Formula:
COUNT equipment WHERE not deleted AND criticality = first level of `EQUIPMENT.CRITICALITY` AND (status tagged `down` in `EQUIPMENT.STATUS` OR stopped by a breakdown) — `CRITICAL_DOWN_SQL` (`assets/taxonomy_reference.rs`)

Stopped by a breakdown: not retired, and a work order with `is_depannage` = 1 and `machine_stopped` = 1, not closed or cancelled, whose return to service is not confirmed. It ends at the first of: a verification `pass` with `return_to_service_confirmed` = 1 made at or after `actual_end` and, for a reopened order, after its latest reopening and completion (`wo::reverification`); closed; cancelled. Completed ("Terminé") alone does not end it; waiting for a permit and on hold count; a reopened order counts again.

Inputs:
- Equipment criticality and status (Données de référence), breakdown work orders, their verifications

Required fields:
- criticality ref, status ref; `is_depannage`, `machine_stopped`, status, `actual_end`; verification result, `return_to_service_confirmed`, `verified_at`

Semantic key:
`CRITICAL_DOWN`

Permission:
`eq.view`

Default roles:
—

Trend sense:
up-bad

Default target:
Prior count (7d)

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Vue d'ensemble Overview strip (when enabled)
- Home « À traiter maintenant » block (2026-12): `get_home_supervision.assets.critical_down`, with the stopped critical equipment as tiles (code, name, status label or « Arrêté (panne) » with its breakdown order)
- The equipment page's "down" tile is another figure: it counts the status only (`STATUS_DOWN_SQL`)

Status:
Partial

---

# KPI-044

Nom:
Fleet Data Quality (coding completeness)

Module:
Reliability / Overview / Analytique

Description:
Share of the unplanned failure records of the scope that are completely coded: a failure mode, and a cause or "cause not determined" (the close-out coding is used where the record lacks it). The mechanism is optional: the records without one are shown for information and do not lower the figure. Same predicate and filters on the RAMS home card, the RAMS data-quality page, the Analytique hub and the Vue d'ensemble (`study::fleet_kpis::complete_sql`).

The stored snapshot `data_quality_score` is a sample-size score (1 when the failure count reaches the minimum sample, less below), not data quality: the Analytique hub shows its mean as "Taille d'échantillon" (en "Sample size"), from the snapshots, and never calls it quality.

The OT structurer ("IA" › Proposer le codage at close-out, and the "À structurer" history queue) only proposes values for these fields, from the published reference values; nothing counts until the person saves through the existing close-out or history coding, so this KPI keeps one input path. The audit event `ai.coding_accepted` names the saved fields that were AI suggestions (no separate KPI).

Formula:
complete records / records over the window (live `study::fleet_kpis`)

Inputs:
- `failure_events` and `work_order_failure_details` coding
- Real failures only ("vraie panne", F4, migration 304): a closed work order raises its failure record only when `work_orders.is_failure` makes it one (`wo::types::effective_is_failure`: corrective nature, not declared "pas une vraie panne" at the close or by `set_work_order_failure_flag`; undecided = failure; a work order whose failure record exists stays a failure, `wo::types::stored_failure_sql`). Back-filled closed work orders keep their records, so past figures do not move.

Required fields:
- failure mode, cause / cause not determined

Optional fields:
- mechanism (counted for information only)

Semantic key:
`DATA_QUALITY`

Permission:
`rep.view`

Default roles:
Reliability

Trend sense:
up-good

Default target:
Prior horizon average

Stable band:
±0.5 pt (percentage points) — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Vue d'ensemble Overview strip; drill `/analytics/rams/data-quality`

Status:
Partial

---

# KPI-045

Nom:
Stock-Out (critical articles)

Module:
Inventory / Overview

Description:
Count of active articles with zero or negative available quantity across stock balances.

Formula:
COUNT DISTINCT articles WHERE is_active AND available_qty <= 0

Inputs:
- stock_balances.available_qty, articles.is_active

Required fields:
- available_qty, article identity

Semantic key:
`STOCK_OUT`

Permission:
`inv.view`

Default roles:
Storekeeper

Trend sense:
up-bad

Default target:
Prior count

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Vue d'ensemble Overview strip

Status:
Partial

---

# KPI-046

Nom:
Reorder Alerts

Module:
Inventory / Overview

Description:
Count of article/warehouse combinations at or below reorder point requiring replenishment.

Formula:
COUNT evaluate_reorder recommendations (reorder_point or min_stock trigger)

Inputs:
- reorder_point, min_stock, available_qty

Required fields:
- Article stock parameters, balances

Semantic key:
`REORDER_ALERT`

Permission:
`inv.view`

Default roles:
Storekeeper

Trend sense:
up-bad

Default target:
Prior count

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Vue d'ensemble Overview strip

Status:
Partial

---

## Equipment registry strip (AssetRegistryPage)

Filter-scoped metrics for the Equipment page health/risk monitor. Layout (later) is separate from Overview `overview_kpis`. Values computed by `get_equipment_registry_metrics` under the active SmartFilterBar scope (class, family, status, org, search).

| Semantic key | Catalog | Permission | Viz | Trend |
|---|---|---|---|---|
| `EQUIP_STATUS_SUMMARY` | KPI-047 | `eq.view` | alert | up-bad |
| `EQUIP_CRITICAL_AT_RISK` | KPI-048 | `eq.view` | alert | up-bad |
| `EQUIP_HEALTH_SCORE` | KPI-049 | `eq.view` | gauge | up-good |
| `EQUIP_OPEN_WORK` | KPI-050 | `eq.view` | histogram | up-bad |
| `EQUIP_STALE_METERS` | KPI-051 | `eq.view` | alert | up-bad |

Registry SSOT: `shared/equipment-kpi-registry.ts` (not the Overview strip registry).

---

# KPI-047

Nom:
Equipment Status Summary (active vs down)

Module:
Assets / Equipment Registry

Description:
Within the current registry filter scope, count assets in active/in-service (or standby) states versus out-of-service / down states. Primary strip value is the down count for alert attention; active count is returned alongside for display.

Formula:
active_count = COUNT scoped WHERE status IN (IN_SERVICE, STANDBY, active_in_service, …)
down_count = COUNT scoped WHERE status IN (OUT_OF_SERVICE, down, out_of_service, inactive, …)
  OR a breakdown order keeps the machine stopped (return to service not confirmed; not counted as active)
value = down_count

Inputs:
- equipment lifecycle / EQUIPMENT.STATUS reference
- SmartFilterBar scope

Required fields:
- lifecycle_status / equipment_status_ref_id
- deleted_at

Semantic key:
`EQUIP_STATUS_SUMMARY`

Permission:
`eq.view`

Default roles:
Equipment operators / planners with `eq.view`

Trend sense:
up-bad

Default target:
Prior 7d down count in same filter (when available)

Displayed:
- Equipment registry KPI strip (`VisualMetricCard`, alert viz)

Status:
Partial

---

# KPI-048

Nom:
Critical Assets at Risk

Module:
Assets / Equipment Registry

Description:
Count of criticality-A (or equivalent) assets in the filtered scope that are down/out-of-service OR have at least one open DI or open WO.

Formula:
COUNT distinct equipment WHERE criticality IN (A, critical, CRITICAL)
  AND (status is down/out-of-service OR a breakdown order keeps the machine stopped
       OR EXISTS open DI OR EXISTS open WO)

Inputs:
- criticality reference
- status
- open intervention_requests / work_orders

Required fields:
- equipment_criticality_ref_id / criticality_value_id
- status
- DI/WO equipment_id + status

Semantic key:
`EQUIP_CRITICAL_AT_RISK`

Permission:
`eq.view`

Default roles:
—

Trend sense:
up-bad

Default target:
Prior 7d count

Displayed:
- Equipment registry KPI strip (alert / pulsing when > 0)

Status:
Partial

---

# KPI-049

Nom:
Average Asset Health Index

Module:
Assets / Equipment Registry

Description:
Mean composite health score (0–100) across filtered assets that have enough lifecycle/meter evidence to score — same formula family as `get_asset_health_score`.

Formula:
AVG(health_score) WHERE score IS NOT NULL over filtered scope (capped population for performance)

Inputs:
- lifecycle event recency
- meter last_read_at
- open DI/WO counts

Required fields:
- equipment_lifecycle_events, equipment_meters, DI/WO links

Semantic key:
`EQUIP_HEALTH_SCORE`

Permission:
`eq.view`

Default roles:
—

Trend sense:
up-good

Default target:
Prior horizon average when available

Displayed:
- Equipment registry KPI strip (gauge)

Status:
Partial

---

# KPI-050

Nom:
Assets with Active Work

Module:
Assets / Equipment Registry

Description:
Count of filtered assets that have at least one open DI and/or non-terminal WO.

Formula:
COUNT DISTINCT equipment_id with open DI OR open WO within filtered equipment set

Inputs:
- intervention_requests, work_orders, statuses

Required fields:
- equipment_id on DI/WO
- status codes

Semantic key:
`EQUIP_OPEN_WORK`

Permission:
`eq.view`

Default roles:
—

Trend sense:
up-bad

Default target:
Prior count / 30d daily series for histogram

Displayed:
- Equipment registry KPI strip (histogram)

Status:
Partial

---

# KPI-051

Nom:
Stale Counter Readings

Module:
Assets / Equipment Registry

Description:
Count of filtered assets that have at least one active meter with no reading or last_read_at older than the stale threshold (30 days), aligned with health meter recency bands.

Formula:
COUNT DISTINCT equipment WHERE EXISTS active meter AND (last_read_at IS NULL OR last_read_at < now - 30d)

Inputs:
- equipment_meters.is_active, last_read_at

Required fields:
- equipment_meters

Semantic key:
`EQUIP_STALE_METERS`

Permission:
`eq.view`

Default roles:
—

Trend sense:
up-bad

Default target:
Prior count

Displayed:
- Equipment registry KPI strip (amber alert)

Status:
Partial

---

# KPI-052

Nom:
Schedule Compliance (SMRP)

Module:
RAMS & Analytics (SMRP)

Description:
Share of scheduled maintenance hours completed as scheduled in the period (SMRP 5.4.1). Analytics hub SMRP section.

Formula:
Computed in Rust (`analytics::smrp`); see that module.

Semantic key:
`SCHEDULE_COMPLIANCE` (SMRP registry in `shared/overview-kpi-registry.ts`)

Permission:
`plan.view` (opens /planning)

Trend sense:
up-good

Stable band:
±0.5 pt (percentage points) — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- Analytics hub (`/analytics/dashboards`) SMRP section tile

Status:
Implemented

---

# KPI-053

Nom:
Planned Work Share (SMRP work mix)

Module:
RAMS & Analytics (SMRP)

Description:
Share of completed work (hours, or count when hours are missing) that was planned. Analytics hub SMRP section.

Formula:
Computed in Rust (`analytics::smrp`); see that module.

Semantic key:
`WORK_MIX_PLANNED` (SMRP registry in `shared/overview-kpi-registry.ts`)

Permission:
`ot.view`

Trend sense:
up-good

Stable band:
±0.5 pt (percentage points) — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- Analytics hub (`/analytics/dashboards`) SMRP section tile

Status:
Implemented

---

# KPI-054

Nom:
Reactive Work Share (SMRP work mix)

Module:
RAMS & Analytics (SMRP)

Description:
Share of completed work that was reactive (corrective, not emergency). Analytics hub SMRP section.

Formula:
Computed in Rust (`analytics::smrp`); see that module.

Semantic key:
`WORK_MIX_REACTIVE` (SMRP registry in `shared/overview-kpi-registry.ts`)

Permission:
`ot.view`

Trend sense:
up-bad

Stable band:
±0.5 pt (percentage points) — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- Analytics hub (`/analytics/dashboards`) SMRP section tile

Status:
Implemented

---

# KPI-055

Nom:
Emergency Work Share (SMRP work mix)

Module:
RAMS & Analytics (SMRP)

Description:
Share of completed work that was emergency. Analytics hub SMRP section.

Formula:
Computed in Rust (`analytics::smrp`); see that module.

Semantic key:
`WORK_MIX_EMERGENCY` (SMRP registry in `shared/overview-kpi-registry.ts`)

Permission:
`ot.view`

Trend sense:
up-bad

Stable band:
±0.5 pt (percentage points) — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- Analytics hub (`/analytics/dashboards`) SMRP section tile

Status:
Implemented

---

# KPI-056

Nom:
Maintenance Cost to Replacement Asset Value (SMRP)

Module:
RAMS & Analytics (SMRP)

Description:
Annualised maintenance cost divided by the replacement value of the assets that have one (SMRP 3.5.1). A small ratio (a few percent a year): it moves by hundredths of a point. Analytics hub SMRP section.

Formula:
Computed in Rust (`analytics::smrp`); see that module.

Semantic key:
`COST_TO_RAV` (SMRP registry in `shared/overview-kpi-registry.ts`)

Permission:
`eq.view`

Trend sense:
up-bad

Stable band:
±0.05 pt (percentage points) — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- Analytics hub (`/analytics/dashboards`) SMRP section tile

Status:
Implemented

---

# KPI-057

Nom:
Open Work Orders (not yet closed)

Module:
Analytics hub

Description:
Work orders not yet closed: every status except closed and cancelled, so completed work orders waiting for close-out are counted. Not the in-progress count of KPI-039.

Formula:
COUNT work_orders WHERE status.code NOT IN ('closed', 'cancelled')
(at an instant: created by then and not closed or cancelled by then)
Computed in Rust by `analytics::as_of::wo_open_at`. The trend compares the same measure now and at the start of the horizon.

Semantic key:
`open_wos` (hub registry in `shared/overview-kpi-registry.ts`)

Permission:
`ot.view`

Trend sense:
up-bad

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Analytics hub (`/analytics/dashboards`) tile

Status:
Implemented

---

# KPI-058

Nom:
Registered Assets

Module:
Analytics hub

Description:
Number of registered assets that are not deleted; the hub tile is captioned "in service".

Formula:
COUNT equipment WHERE deleted_at IS NULL
(at an instant: created by then and not deleted by then)
Computed in Rust by `analytics::as_of::assets_at`. The trend compares the same measure now and at the start of the horizon.

Semantic key:
`total_assets` (hub registry in `shared/overview-kpi-registry.ts`)

Permission:
`eq.view`

Trend sense:
up-good

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Analytics hub (`/analytics/dashboards`) tile

Status:
Implemented

---

# KPI-059

Nom:
Overdue Items (combined)

Module:
Analytics hub

Description:
Requests waiting more than 7 days, plus PM occurrences past their tolerance window, plus work orders past their due day (the `OT_OVERDUE` rule). Each part is counted only when the user holds its view permission.

Formula:
COUNT intervention_requests open for 7 days or more (`di.view`)
+ COUNT pm_occurrences pending and overdue (`pm.view`)
+ COUNT work_orders whose work is not done and whose due day is past (`ot.view`, the `OT_OVERDUE` rule)
Computed in Rust by `analytics::projection::build_executive_dashboard` (parts: `as_of::di_open_at` with a 7-day wait, `as_of::pm_overdue_at`, `as_of::wo_overdue_at`). The trend compares the same measure now and at the start of the horizon.

Semantic key:
`overdue_items` (hub registry in `shared/overview-kpi-registry.ts`)

Permission:
`di.view`, `pm.view` or `ot.view`

Trend sense:
up-bad

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Analytics hub (`/analytics/dashboards`) tile

Status:
Implemented

---

# KPI-060

Nom:
PM Overdue

Module:
Analytics hub

Description:
PM occurrences still pending and past their last day on time.

Formula:
COUNT pm_occurrences WHERE status NOT IN ('completed','cancelled','missed')
AND due_at IS NOT NULL AND last day on time < today
PM due-day rule (`pm::due_day`, and `pmDueDay` on the screens): a `due_at` at 00:00:00 UTC is that calendar day, one with a real time is the PC's day at that moment; today is the PC's day. The last day on time is the due day plus the late tolerance of `window_end_at`. An occurrence is at most one of overdue, due today, due in the next 7 days. An occurrence whose order's work is done and not yet closed is not overdue (`pm::due_day::PM_WORK_FINISHED_SQL`, as it stood at the instant for a past figure).
Computed in Rust by `analytics::as_of::pm_overdue_at`. The trend compares the same measure now and at the start of the horizon.

Semantic key:
`pm_overdue` (hub registry in `shared/overview-kpi-registry.ts`)

Permission:
`pm.view`

Trend sense:
up-bad

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Analytics hub (`/analytics/dashboards`) tile

Status:
Implemented

---

# KPI-061

Nom:
PM Due in the Next 7 Days

Module:
Analytics hub

Description:
PM occurrences still pending whose due day is after today and at most 7 days later (PM due-day rule, KPI-060). A workload, not a fault: the change is shown but never coloured (D15).

Formula:
COUNT pm_occurrences pending WHERE due day BETWEEN today + 1 AND today + 7
Computed in Rust by `analytics::as_of::pm_due_at` (`PmDueWindow::NextDays(7)`). The trend compares the same measure now and at the start of the horizon.

Semantic key:
`pm_due_next_7d` (hub registry in `shared/overview-kpi-registry.ts`)

Permission:
`pm.view`

Trend sense:
neutral (D15: only overdue is red)

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written; a change smaller than this reads "stable")

Displayed:
- Analytics hub (`/analytics/dashboards`) tile

Status:
Implemented

---

# KPI-062

Nom:
Downtime Concentration (top-5 equipment share)

Module:
Reliability (RAMS)

Description:
Share of the scope's unplanned downtime hours caused by the equipment with the most downtime over the window. Answers "which equipment costs me the most stops": the Pareto view of RAMS "Équipements pénalisants" (`/reliability/bad-actors?view=pareto`, bars per equipment + cumulative share, 80 % mark).

Formula:
Cumulative Σ downtime_share of the rows of the fleet ranking ordered by downtime (desc)
= Σ downtime_hours(top N) / Σ downtime_hours(scope)
Rows and shares come from the live `study::fleet_kpis` fleet view (`get_reliability_fleet_view`, `sort_by = downtime`); the cumulative share is summed client-side, no new stored value.

Inputs:
- Fleet view rows of the scope (period, site, class): `downtime_hours`, `downtime_share`

Required fields:
- `failure_events` unplanned records with their downtime (as for KPI-033 / KPI-034)

Displayed:
- RAMS "Équipements pénalisants", Pareto view

Derived metrics:
- Per-class MTBF / MTTR / A_o (RAMS "Équipements pénalisants", view "Par classe"): the KPI-033/034/A_o calculation run once per equipment class of the scope, so classes are compared instead of read as one fleet average.

Status:
Implemented

---

# KPI-063

Nom:
Failure trend and reliability growth (Crow-AMSAA β, instantaneous MTBF)

Module:
Reliability (RAMS) — reliability study, step 2

Description:
Whether the failures of the study equipment come faster, slower or at a steady rate over the study period, and the MTBF at the end of the period. A significant trend means repairs do not renew the equipment, so the Weibull of times between failures is doubtful (`renewal_doubtful`). Also the measure of reliability growth after a modification campaign.

Formula:
- Laplace test (several equipment, time-terminated): U = (Σ t_ij − Σ n_i T_i / 2) / √(Σ n_i T_i² / 12), standard normal.
- MIL-HDBK-189 test: χ² = 2 Σ ln(T_i / t_ij), 2N degrees of freedom.
- Verdict at 5 % (two-sided): `deteriorating` | `improving` | `no_trend` | `insufficient_data` (fewer than 3 failures).
- Crow-AMSAA power-law NHPP: common end T: β̂ = N / Σ ln(T/t), unbiased β̄ = (N−1)/N · β̂ with χ² bounds, λ = N / (K·T^β̄); instantaneous MTBF = K·T / (N·β̄) with Crow's approximate bounds (NIST 8.1.7.2); different ends: profile MLE with Fisher bounds. Confidence: `LIFE_CONFIDENCE` (90 %).
- `src-tauri/src/reliability/trend.rs`, `study::analysis::study_trend`; IPC `get_reliability_study_life_diagnostics`.

Inputs:
- Study failure records counted in the trend (included, or left out of the Weibull only because their age is unknown or zero), their instant, the study period and each equipment's clock (calendar or operating hours)

Required fields:
- `reliability_study_records` / `failure_events` event instants; study period start and end; study assets

Permission:
`ram.view`

Trend sense:
`neutral` (β < 1 improving, β > 1 deteriorating)

Displayed:
- Reliability study › Life analysis › « Checks of the life analysis » card: trend verdict, MIL-HDBK-189 and Laplace statistics and p-values, Crow-AMSAA β with its interval and the current MTBF, the renewal warning, the Weibull goodness of fit (Anderson–Darling, β = 1 test, AIC) and the competing-modes sensitivity. Recomputed when the study records change. Not yet in the printed study report.

Audit:
- Goodness of fit of the Weibull of the same study (Anderson–Darling with bootstrap p-value, likelihood-ratio test of β = 1, AIC) comes from the same call; the bootstrap seed is fixed so a validated report can be reproduced.

Status:
Partial (engine, IPC and study screen; printed report pending)

---

# KPI-064

Nom:
Spare stock service level (Poisson)

Module:
Reliability (RAMS) / Inventory

Description:
Probability that the stock of a spare covers the failures of the installed parts during one replenishment lead time, and the smallest stock that reaches a target service level.

Formula:
m = n · λ · L (installed quantity × failure rate per hour × lead time in hours); P(demand ≤ S) = Σ_{k≤S} e^{−m} m^k / k! = Q(S+1, m); recommended S = smallest stock with P ≥ target. Poisson demand per Drenick's theorem (many independent parts). `src-tauri/src/reliability/spares.rs`; IPC `compute_reliability_spares`.

Inputs:
- Installed quantity, failure rate (1/MTBF of the study or class), lead time, target service level, current stock (optional)

Required fields:
- Study fit or fleet MTBF; article lead time and stock on hand (inventory)

Permission:
`ram.view`

Trend sense:
`up-good`

Displayed:
- Reliability study › Life analysis › « Spare parts » card: recommended stock and its service level, expected demand over the lead time, the level of the current stock, and the level of every stock up to the recommendation. The MTBF is the mean life of the study's Weibull fit or a typed value; the installed quantity starts at the study's equipment count. Nothing is saved.

Status:
Partial (engine, IPC and study screen; lead time and stock on hand are typed, not yet read from the inventory article)

---

# KPI-065

Nom:
Safety instrumented function: PFDavg, PFH and SIL reached

Module:
Reliability (RAMS) — safety integrity (SIL)

Description:
How often a safety instrumented function would fail to act on a demand (low demand: average probability of failure on demand, PFDavg, and the risk reduction factor 1/PFDavg) or how often it fails dangerously per hour (high demand or continuous: PFH), and the safety integrity level that reaches once the architecture is checked.

Formula:
- Each channel: detected dangerous failures λDD = λD·DC repaired in MTTR; undetected failures revealed by the proof test λDU·PTC (periodically tested component: found at the end of each test, then repaired for MRT); undetected failures the test does not reveal λDU·(1−PTC), hidden for the mission time; off line during its test when not available during the test.
- Common cause: β-factor (IEC 61508-6 Annex D), β·λDU and βD·λDD in series with the voting, revealed by any channel's test (with staggered tests this assumes the procedure restores every channel when a common-cause failure is found; noted); not applied without redundancy (M = N).
- Subsystem MooN: lost when fewer than M channels work. SIF: subsystems in series, PFD(t) = 1 − Π(1 − PFDᵢ(t)).
- PFDavg = (1/T_mission) ∫ PFD(t) dt (exact time average, Gauss–Legendre between test, repair and test-window instants); PFDmax = peak of PFD(t).
- PFH = (1/T_mission) ∫ Σⱼ λⱼ(1 − qⱼ(t)) Iⱼ(t) dt over the undetected-failure parts (Birnbaum importance Iⱼ); detected failures are assumed acted on (a detected failure that alone loses the function — no fault tolerance, or the βD common cause of a redundant subsystem — assumes the safe state, noted), test windows are not counted (noted).
- Cross-check: IEC 61508-6 Annex B simplified formulas (B.3.2.2, B.3.3.2) for 1oo1, 1oo2, 2oo2, 2oo3, 1oo3 with a full proof test, simultaneous tests and no test window.
- SIL: IEC 61508-1 Table 2 (PFDavg: SIL 4 < 1e-4, SIL 3 < 1e-3, SIL 2 < 1e-2, SIL 1 < 1e-1) or Table 3 (PFH: < 1e-8, 1e-7, 1e-6, 1e-5), limited by IEC 61508-2 §7.4.4: Route 1H (safe failure fraction (λS + λDD)/(λS + λD), λS without no-part / no-effect failures, and HFT = N − M, Tables 2 and 3 for type A / type B elements) or Route 2H (minimum HFT, §7.4.4.3.1, only once the analyst confirms field-feedback data at 90 % confidence, §7.4.4.3.3); and by the systematic capability given per subsystem (§7.4.2.2). Subsystems in series take the lowest. No SIL is claimed while the architecture or the systematic capability is not established; under Route 2H no architecture SIL is shown before the data basis is confirmed.
- Bounds: proof test interval at least 1 h (counted in floating point), at most 10,000 tests per channel, work bounded so the heaviest accepted input runs in about 1 s.
- `src-tauri/src/reliability/sil.rs`; IPC `compute_reliability_sif` (live), `save_reliability_study_sif` (saved with the study).

Inputs:
- Per subsystem: voting M and N, λD, DC, λS (for Route 1H), β, βD, proof test interval, first test per channel (staggering), proof test coverage, test duration, availability during the test, MRT, MTTR, element type A / B, systematic capability
- Per function: demand mode, mission time (at least one test interval), route 1H / 2H, Route 2H data basis confirmed, target SIL

Required fields:
- `reliability_studies.sif_json` (migration 306): the inputs above, the result computed at the save and the save time; synchronised with the study row, frozen in a validated revision through the study report (system model)

Permission:
`ram.view`

Trend sense:
`down-good` (PFDavg, PFH); `up-good` (SIL, risk reduction factor)

Displayed:
- RAMS › study workspace › SIL tab (`src/components/reliability/workspace/SilPane.tsx`, results in `sil-parts.tsx`): PFDavg, risk reduction factor, peak PFD (low demand) or PFH (high demand), SIL reached with its three limits, subsystem table with shares, SFF, architecture SIL and the Annex B cross-check, PFD(t) curve with the SIL bands, notes in FR/EN
- Study report and validated revisions (system model section)

Status:
Implemented (engine, screen, stored with the study)

---

# KPI-066

Nom:
Fault tree: top-event probability with K-out-of-N gates and common-cause failures

Module:
Reliability (RAMS) — fault tree analysis

Description:
Probability that the undesired top event of a fault tree occurs, with its minimal cut sets, where redundant components can share common-cause failures and gates can vote K out of N.

Formula:
- Minimal cut sets by MOCUS: OR = union, AND = cross product, K-out-of-N = union of the cross products of every K inputs, inhibit = input AND condition; absorption keeps only minimal sets.
- Common cause (NUREG/CR-5485, IEC 61508-6 Annex D) per group of m identical basic events of total probability Qt: MGL (m ≤ 4) Q_k = Π_{i≤k} ρᵢ · (1 − ρ_{k+1}) · Qt / C(m−1, k−1) per subset of k members, ρ₁ = 1, ρ₂ = β, ρ₃ = γ, ρ₄ = δ, ρₘ₊₁ = 0; β-factor Q₁ = (1 − β)·Qt and one event of all members Qₘ = β·Qt. A member fails by its independent part or any common event containing it.
- Top probability: exact inclusion–exclusion up to 16 minimal cut sets, else the min-cut upper bound 1 − Π(1 − P(Cᵢ)) (stated in the result).
- Importance in the study fault tree (`system_model::evaluate_ft_spec`): Birnbaum, Fussell–Vesely and RAW per basic event and per common-cause event, recomputed over the same minimal cut sets (`fta_eval::top_probability_of`); for a group member they are about its independent failure.
- `src-tauri/src/reliability/fta_rbd_eta/fta_eval.rs`; IPC `evaluate_fta_model`, `evaluate_reliability_study_fault_tree`, `save_reliability_study_system_model`.

Inputs:
- Basic events (probability, manual or from the equipment history), gates (AND, OR, K-out-of-N with K, inhibit), common-cause groups (members, model β-factor / MGL, β, γ, δ)

Required fields:
- FTA model `graph_json` (`nodes`, optional `ccf_groups`); older graphs without groups load unchanged
- Study fault tree `FtSpec` (`nodes[].k`, optional `ccf_groups` with `label`; β entered in %, stored as a fraction), kept as `study_spec` in the same `graph_json`

Permission:
`ram.analyze` (evaluate), `ram.manage` (edit the model), `ram.view` (read the stored result)

Trend sense:
`down-good`

Displayed:
- Fault-tree screen, study fault tree (gate types, k, inhibit condition, common-cause groups card, common-cause rows in the importance table) and study report

Status:
Implemented

---

# KPI-067

Nom:
System unavailability U(t) and availability of an RBD (study workspace)

Module:
Reliability (RAMS) — reliability study, RBD workspace

Description:
How likely the studied system is to be down over the mission, from its reliability block diagram: the unavailability curve U(t) with its mean, largest and smallest value, the system reliability at the mission time, the contribution of every block, and the system availability (1 − mean U). Shown beside the diagram (grids, chart on the canvas) and kept with the study.

Formula:
- Exact evaluation of the diagram by the existing engine (`study::system_model::evaluate_rbd_model`, IPC `evaluate_reliability_study_rbd`): R_system(t) from the block reliabilities (series, parallel, k-out-of-n).
- U(t) = 1 − A_system(t), repairs included: each block with a failure law (β, η) and a repair time (MTTR) is a work-then-repair alternating renewal process (Weibull work time, exponential repair of mean MTTR, as good as new after repair, the same process the simulation plays); its point unavailability is solved on a grid (`rbd-availability.ts`: U(t) = D(t) + ∫ D(t − u) dM(u)); the engine then combines the blocks' A(t) through the diagram. For an exponential block U settles near λ·MTTR / (1 + λ·MTTR). A block with no repair time is not repaired (its A is R(t)) and is listed in the results grid; with no repair time anywhere the canvas shows the reliability instead of an availability. Asked on a grid of 24 times up to the mission; mean = time-average of the piecewise-linear curve, max and min over the points after t = 0. Per block: the same 1 − A(t), time-averaged.
- Availability = 1 − mean U (one figure on the canvas tag and in the results grid). The Monte Carlo simulation (IPC `simulate_reliability_study_system`, 1000 trials, fixed seed 1) supplies the blocks' laws and repair times and the spread of availability (p5 – p95), failures and downtime.
- Common-cause (β) is stored with the diagram but not applied until the common-cause engine is merged; the screen says "Non calculé" and shows no figure for it.

Inputs:
- RBD (blocks, series / parallel / k-out-of-n links), the life law of every block (study fit, equipment history, Weibull, exponential, reliability or rate), mission time, block MTTR

Required fields:
- `rbd_models.graph_json` (`rbd`, plus the diagram document under `workspace`), study mission hours; life data of the study or of the equipment

Permission:
`ram.view` (read), `ram.analyze` (edit and calculate)

Trend sense:
`down-good` for U(t); `up-good` for availability and reliability

Displayed:
- Reliability study — RBD workspace (right-panel grids Résultats / Blocs, U(t) chart and availability tag on the canvas)

Status:
Partial (engine and workspace; common-cause and SIL pie pending)

---

# KPI-068

Nom:
Work mix by maintenance nature, per month (5 natures)

Module:
RAMS & Analytics — "Tableaux de bord" (Responsable, Technicien)

Description:
Hours of completed work per month split into the five bars Préventif, Conditionnel, Amélioration, Correctif and Urgence, plus a grey "Non classé" segment for work orders whose type carries no maintenance nature (never folded into another bar; the count links to `list_work_order_types_to_review`). Shows how the work balance moves month by month. EN 13306: predictive maintenance is condition-based maintenance done after a forecast, so it belongs to Conditionnel (CMMS Advisor F4 Q6).

Formula:
Per month m of the period (months overlapping `[now − P, now)`, the first and last clipped to the period), for each bar b:
hours(m, b) = Σ over work orders not cancelled, completed at `COALESCE(mechanically_completed_at, closed_at)` in m ∩ period, whose type nature maps to b, of `SUM(work_order_interveners.hours_worked)`, else `actual_duration_hours`
share(m, b) = hours(m, b) / Σ_b hours(m, b) × 100
Mapping of the type nature (`reference_values.semantic_tag`, `MaintenanceNature::parse`): Préventif = `preventive_predetermined`; Conditionnel = `preventive_condition_based` + `preventive_predictive`; Amélioration = `improvement`; Correctif = `corrective_deferred`; Urgence = `corrective_immediate`; Non classé = no nature.
Basis: the `SmrpWorkMix.basis` rule — when the period has no recorded hours the whole chart is in work-order counts ("en nombre d'OT").
Check: over the period, Préventif + Conditionnel + Amélioration = KPI-053 planned numerator, Correctif + Urgence = KPI-054 reactive numerator, Urgence = KPI-055 numerator (same window, same hours, same completion date).
Computed in Rust (`analytics::role_dashboard::work_mix_monthly`, hours and completion date shared with `analytics::smrp`); IPC `get_role_dashboard_kpis` (`work_mix_monthly`, with the totals of the period and of the period before).

Inputs:
- Work orders: type, status, completion date, site (`entity_id`)
- Labour lines `work_order_interveners.hours_worked`, else `work_orders.actual_duration_hours`

Required fields:
- `work_orders.type_id`, `status_id`, `mechanically_completed_at`, `closed_at`, `actual_duration_hours`, `entity_id`
- `reference_values.semantic_tag` of the work-order types
- `work_order_interveners.hours_worked`

Permission:
`ot.view` (rows of the reader's sites only)

Displayed:
- "Tableaux de bord" — Responsable chart; Technicien chart (filtered to the user, next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-069

Nom:
Bad actors — top 10 equipment by downtime, cost or failure count

Module:
RAMS & Analytics — "Tableaux de bord" (Responsable, Fiabiliste)

Description:
The equipment that hurt the period most, rankable by unplanned downtime, by the corrective cost of their failures or by their number of failures, each with the same figures over the period before. Real failures only.

Formula:
Per equipment over the period (the failure records of `study::fleet_kpis` scope: `failure_events.is_planned = 0`, equipment not deleted, dated `COALESCE(failed_at, detected_at, created_at)` in the window and inside the equipment's service period):
- downtime_hours = Σ `failure_events.downtime_duration_hours` (the KPI-062 measure)
- failure_count = number of those records
- cost = Σ of each record's corrective cost as `v_cost_of_failure.total_corrective_cost` counts it (imported history record: labour + parts + services; else its work order's `total_cost`)
Rows = the union of the top 10 by each of the three measures (top 10 by cost only with the finance view), ordered by downtime; sorting on any measure and keeping the first 10 gives that measure's true top 10.
Computed in Rust (`analytics::role_dashboard::bad_actors`); IPC `get_role_dashboard_kpis` (`bad_actors`).

Inputs:
- Failure records, equipment, their source work orders or history records

Required fields:
- `failure_events.is_planned`, `downtime_duration_hours`, `failed_at` / `detected_at` / `created_at`, `source_type`, `source_id`
- `work_orders.total_cost`; `wo_history_records.labor_cost`, `parts_cost`, `service_cost`
- `equipment.installed_at_node_id`, `commissioning_date`, `decommissioned_at`

Permission:
`ram.view` (equipment of the reader's sites); cost needs `fin.view` at the equipment's site (else `null`)

Displayed:
- "Tableaux de bord" — Responsable and Fiabiliste chart (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-070

Nom:
Maintenance cost per month by nature of cost (labour, parts, contractors)

Module:
Finance / RAMS & Analytics — "Tableaux de bord" (Responsable, Magasinier)

Description:
Work-order cost settled into the budget, per month, split into Main-d'œuvre, Pièces and Sous-traitance (plus "Autre" so the months add up to the total). The parts column is the Magasinier chart "Coût pièces par mois".

Formula:
Per month m (months overlapping the period, clipped to it) and budget bucket k:
cost(m, k) = Σ `budget_actuals.amount_base` of the OT settlement flow (`source_type` `wo_settlement` or `wo_late_cost`, `posting_status` posted or reversed, reversals netted), dated `COALESCE(event_at, posted_at)` in m ∩ period, with `budget_bucket` = k (`labor`, `parts`, `services` = sous-traitance, `other`)
Σ over months and buckets = the KPI-037 `maintenance_cost` of the same window (`finance::settlement::settled_wo_cost_between`): same rows, only split. Tenant base currency.
Computed in Rust (`analytics::role_dashboard::cost_split_monthly`); IPC `get_role_dashboard_kpis` (`cost_split_monthly`, with the totals of the period and of the period before).

Inputs:
- Budget actuals posted by the OT settlement, their work order's site

Required fields:
- `budget_actuals.amount_base`, `budget_bucket`, `source_type`, `posting_status`, `event_at`, `posted_at`, `work_order_id`
- `work_orders.entity_id`

Permission:
`fin.view` (work orders of the reader's sites); `null` without it

Displayed:
- "Tableaux de bord" — Responsable chart; Magasinier chart (parts column) (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-071

Nom:
Open work-order ageing (0–7 / 8–30 / 31–90 / > 90 days)

Module:
Work orders / RAMS & Analytics — "Tableaux de bord" (Responsable, Planificateur, Technicien)

Description:
How long the work still ahead has been waiting: open work orders counted by age since their creation, in four fixed buckets, "à ce jour". The period selector does not change it. Drafts waiting for approval are backlog too, so the age runs from the work order's creation, not from its release; the wait before a request becomes a work order is in the DI SLA figures (CMMS Advisor F4 Q3).

Formula:
Open = `wo::backlog::OPEN_STATUS_SQL` (draft to on hold, rule `open_work_to_do`).
age = floor(julianday(now) − julianday(work_orders.created_at)) in whole days; bucket = the first of 7, 30, 90 that age does not exceed, else "> 90" (0–7 includes day 7). The bucket bounds are one constant, `wo::backlog::WO_AGE_BUCKET_MAX_DAYS`, used by every ageing chart.
Computed in Rust (`analytics::role_dashboard::wo_ageing`); IPC `get_role_dashboard_kpis` (`wo_ageing`).

Inputs:
- Open work orders, their creation date and site

Required fields:
- `work_orders.created_at`, `status_id`, `entity_id`

Permission:
`ot.view` (work orders of the reader's sites)

Displayed:
- "Tableaux de bord" — Responsable and Planificateur chart; Technicien chart filtered to the assignee (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-072

Nom:
Permits issued (Permis délivrés)

Module:
Permits to work (HSE) — "Tableaux de bord", HSE row

Description:
Work permits issued in the period: the permit-to-work activity the HSE row is read against.

Formula:
COUNT work_permits WHERE issued_at in [now − P, now); previous = the same over [now − 2P, now − P)
Computed in Rust (`analytics::role_dashboard`, `hse.permits.issued`); IPC `get_role_dashboard_kpis`.

Inputs:
- Permits, their issue time and site

Required fields:
- `work_permits.issued_at`, `entity_id`

Semantic key:
`PERMITS_ISSUED` (role dashboard registry in `shared/overview-kpi-registry.ts`)

Permission:
`ptw.view` (permits of the reader's sites)

Trend sense:
neutral (activity, neither good nor bad)

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- "Tableaux de bord" — HSE tile (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-073

Nom:
Permit suspensions (Suspensions)

Module:
Permits to work (HSE) — "Tableaux de bord", HSE row

Description:
Suspension events of work permits in the period. Each suspension counts (a permit suspended twice counts twice).

Formula:
COUNT permit_suspensions WHERE suspended_at in the period (permit at the reader's sites); previous = the period before
Computed in Rust (`analytics::role_dashboard`, `hse.permits.suspensions`); IPC `get_role_dashboard_kpis`.

Inputs:
- Permit suspension records and their permit's site

Required fields:
- `permit_suspensions.suspended_at`, `permit_id`; `work_permits.entity_id`

Semantic key:
`PERMIT_SUSPENSIONS` (role dashboard registry in `shared/overview-kpi-registry.ts`)

Permission:
`ptw.view`

Trend sense:
neutral (a suspension is a safety stop: more is not by itself worse)

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- "Tableaux de bord" — HSE tile (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-074

Nom:
Permits not handed back by their expiry (Permis hors délai)

Module:
Permits to work (HSE) — "Tableaux de bord", HSE row

Description:
Permits that expired in the period without being handed back or closed by their expiry — the classic permit-to-work audit finding (HSE HSG250). Replaces the dropped "Conflits de permis" tile: the data has no permit-conflict concept (CMMS Advisor F4 Q4).

Formula:
COUNT work_permits WHERE expires_at in the period AND status <> 'cancelled'
AND (COALESCE(handed_back_at, closed_at) IS NULL OR COALESCE(handed_back_at, closed_at) > expires_at)
A permit still open counts. Previous = the same rule over the period before. The open ones match `list_overdue_permits_report`.
Computed in Rust (`analytics::role_dashboard`, `hse.permits.overdue_handback`); IPC `get_role_dashboard_kpis`.

Inputs:
- Permits: expiry, hand-back, close, status, site

Required fields:
- `work_permits.expires_at`, `handed_back_at`, `closed_at`, `status`, `entity_id`

Semantic key:
`PERMITS_OVERDUE_HANDBACK` (role dashboard registry in `shared/overview-kpi-registry.ts`)

Permission:
`ptw.view`

Trend sense:
up-bad

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- "Tableaux de bord" — HSE tile (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-075

Nom:
Forced lock removals (Retraits forcés)

Module:
Permits to work / LOTO (HSE) — "Tableaux de bord", HSE row

Description:
Isolation locks and personal padlocks taken off by force (owner absent) in the period. Each forced removal counts.

Formula:
COUNT permit_isolations WHERE forced_removal = 1 AND removed_at in the period
+ COUNT permit_personal_locks WHERE forced_removal = 1 AND removed_at in the period
(permit at the reader's sites); previous = the period before
Computed in Rust (`analytics::role_dashboard`, `hse.permits.forced_removals`); IPC `get_role_dashboard_kpis`.

Inputs:
- Isolation lines and personal padlocks of the permits, their removal record

Required fields:
- `permit_isolations.forced_removal`, `removed_at`, `permit_id` (migration 249)
- `permit_personal_locks.forced_removal`, `removed_at`, `permit_id` (migration 294)
- `work_permits.entity_id`

Semantic key:
`FORCED_LOCK_REMOVALS` (role dashboard registry in `shared/overview-kpi-registry.ts`)

Permission:
`ptw.view`

Trend sense:
up-bad

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- "Tableaux de bord" — HSE tile (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-076

Nom:
Permit self-approvals (Auto-approbations)

Module:
Permits to work (HSE) — "Tableaux de bord", HSE row

Description:
Permits approved without a verified second person in the period: the approval flagged "auto-approbation" (migration 244) or the HSE approval recorded by the permit's author or submitter (migration 294). Allowed only on sites without four-eyes; 0 is expected elsewhere. Permits only: self-approved stock counts are KPI-080 (CMMS Advisor F4 Q5).

Formula:
COUNT DISTINCT work_permits WHERE (self_approved = 1 AND approved_at in the period) OR (hse_self_approved = 1 AND hse_approved_at in the period)
NULL (not recorded, permits from before migration 244 / 294) is not counted. Previous = the period before.
Computed in Rust (`analytics::role_dashboard`, `hse.permits.self_approvals`); IPC `get_role_dashboard_kpis`.

Inputs:
- Permit approval records

Required fields:
- `work_permits.self_approved`, `approved_at`, `hse_self_approved`, `hse_approved_at`, `entity_id`

Semantic key:
`PERMIT_SELF_APPROVALS` (role dashboard registry in `shared/overview-kpi-registry.ts`)

Permission:
`ptw.view`

Trend sense:
up-bad

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- "Tableaux de bord" — HSE tile (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-077

Nom:
Overdue safety-critical PM (MP sécurité en retard)

Module:
Preventive maintenance (HSE) — "Tableaux de bord", HSE row

Description:
PM occurrences overdue (KPI-060 rule) on safety-critical equipment, "à ce jour". Safety-critical is derived from the criticality assessment, not from class A (class A also holds assets critical only for production or cost) (CMMS Advisor F4 Q1).

Formula:
Safety-critical equipment = its latest assessment (max `assessed_at`, then max id) has safety_score ≥ 4 OR environment_score ≥ 4 (threshold `safety_critical_min_score` of the method constant `RISK_5X5_V1`, `assets::criticality`; not a setting). Equipment never assessed is not counted.
COUNT pm_occurrences overdue at the instant (`analytics::as_of::pm_overdue_where_at`, the KPI-060 rule: pending and past the last day on time) whose equipment `COALESCE(po.equipment_id, plan equipment)` is safety-critical. Previous = the same count at the end of the period before, with the current assessments.
Also returned: active equipment of the reader's sites without any criticality assessment (`equipment_without_assessment`), shown in the "?" so the coverage gap is visible.
Computed in Rust (`analytics::role_dashboard`, `hse.safety_pm_overdue`); IPC `get_role_dashboard_kpis`.

Inputs:
- PM occurrences and plans; equipment criticality assessments

Required fields:
- `pm_occurrences.due_at`, `window_end_at`, `status`, `equipment_id`, `created_at`; `pm_plans.asset_scope_type`, `asset_scope_id`
- `equipment_criticality_assessments.safety_score`, `environment_score`, `assessed_at` (migration 185)

Semantic key:
`SAFETY_PM_OVERDUE` (role dashboard registry in `shared/overview-kpi-registry.ts`)

Permission:
`pm.view` (occurrences of the reader's sites)

Trend sense:
up-bad

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- "Tableaux de bord" — HSE tile (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-078

Nom:
Repeat-failure share of failing equipment (Pannes répétitives %)

Module:
Reliability (RAMS) — "Tableaux de bord", Fiabiliste

Description:
Of the equipment that failed recently, the share flagged "pannes répétitives" by the L2-09 rule: the same rule as the equipment flag and the 5-pourquoi follow-up. The tile also shows the number flagged, because a percentage of small numbers is noisy (CMMS Advisor F4 Q2).

Formula:
At instant t, with N = `reliability.repeat_failure_count` and D = `reliability.repeat_failure_window_days` (tenant settings, Paramètres > Fiabilité):
flagged(t) = equipment (not deleted, at the reader's sites) with ≥ N unplanned failures (`is_planned = 0`, dated `COALESCE(failed_at, detected_at, created_at)`) in [t − D, t]
with_failure(t) = equipment with ≥ 1 such failure in [t − D, t]
value = flagged / with_failure × 100 (pooled counts), at the period end; previous at the end of the period before. D comes from the setting, not from the dashboard period.
Same counting function as the module (`assets::repeat_failures`). Not `reliability_kpi_snapshots.repeat_failure_rate` (same mode within a look-back: another measure).
Computed in Rust (`assets::repeat_failures::repeat_failure_share_at`); IPC `get_role_dashboard_kpis` (`repeat_failures`).

Inputs:
- Failure records, equipment, the two settings

Required fields:
- `failure_events.is_planned`, failure dates, `equipment_id`; `equipment.installed_at_node_id`, `deleted_at`
- `app_settings` `reliability.repeat_failure_count`, `reliability.repeat_failure_window_days`

Semantic key:
`REPEAT_FAILURE_SHARE` (role dashboard registry in `shared/overview-kpi-registry.ts`)

Permission:
`eq.view` (equipment of the reader's sites)

Trend sense:
up-bad

Stable band:
±0.5 pt (percentage points) — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- "Tableaux de bord" — Fiabiliste tile (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-079

Nom:
Stock count accuracy (Exactitude des comptages)

Module:
Inventory — "Tableaux de bord", Magasinier

Description:
Share of the stock count lines entered in the period whose variance is within the plant's tolerance (not "critique", `inventory::count_four_eyes`).

Formula:
accuracy = COUNT inventory_count_lines entered in the period (`created_at`) with is_critical = 0 / COUNT inventory_count_lines entered in the period × 100
Previous = the period before. Warehouses have no site yet (SITE_SCOPED_ROLES O2): the figure is plant-wide, given only to plant-wide `inv.view` holders and only for "Tous mes sites".
Computed in Rust (`analytics::role_dashboard`, `inventory.accuracy`); IPC `get_role_dashboard_kpis`.

Inputs:
- Stock count lines and their tolerance flag

Required fields:
- `inventory_count_lines.is_critical`, `created_at`

Semantic key:
`COUNT_ACCURACY` (role dashboard registry in `shared/overview-kpi-registry.ts`)

Permission:
`inv.view` (plant-wide)

Trend sense:
up-good

Stable band:
±0.5 pt (percentage points) — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- "Tableaux de bord" — Magasinier tile (next PR)

Status:
Partial (engine and IPC; screen pending)

---

# KPI-080

Nom:
Self-approved stock counts (Comptages auto-approuvés)

Module:
Inventory — "Tableaux de bord", Magasinier

Description:
Stock count lines whose above-tolerance variance was approved by the counter themself (four-eyes opt-out, migration 259) in the period.

Formula:
COUNT inventory_count_lines WHERE self_approved = 1 AND approved_at in the period; previous = the period before. Plant-wide, as KPI-079.
Computed in Rust (`analytics::role_dashboard`, `inventory.self_approved`); IPC `get_role_dashboard_kpis`.

Inputs:
- Stock count line approvals

Required fields:
- `inventory_count_lines.self_approved`, `approved_at`

Semantic key:
`COUNT_SELF_APPROVALS` (role dashboard registry in `shared/overview-kpi-registry.ts`)

Permission:
`inv.view` (plant-wide)

Trend sense:
up-bad

Stable band:
±0.5 % of the previous value — `stableBelow` in `shared/overview-kpi-registry.ts` (the only place it is written)

Displayed:
- "Tableaux de bord" — Magasinier tile (next PR)

Status:
Partial (engine and IPC; screen pending)

---


# KPI-081

Nom:
Inherent availability of a redundancy (Markov model of a study)

Module:
Reliability (RAMS) — reliability study, Markov tab

Description:
Long-run share of time a system of identical repairable units is in service (IEC 61165), with the outages per year, the mean outage duration and the unavailability in hours per year. Architectures: one unit, 1-out-of-2 active, 1 + 1 cold standby (start failure), 2-out-of-3, or a typed chain. Inherent: planned preventive maintenance is not in it. Saved with the study; a validated study keeps the stored figures.

Formula:
- Continuous-time Markov chain, state j = number of failed units; λ = 1 / mean up time, μ = 1 / mean down time; repairs min(j, crews)·μ; active units fail at (1 − β)·λ each, common cause β·λ takes all running units down; a standby start fails with probability p (`study::availability::redundancy_chain`).
- Steady state π·Q = 0, Σπ = 1 (`advanced::evaluate_markov`). A = Σ π(up states); outages per year = Σ π_i·q_ij (up i → down j) × 8,766; MUT = A / frequency, MDT = (1 − A) / frequency; unavailability = (1 − A) × 8,766 h/yr.
- Unit times from a study equipment (IEC 61703): mean down time = mean of failure → return to service (waiting included); mean up time = MTBF, or MTBF − mean down time when the MTBF is on calendar hours.

Inputs:
- Architecture, crews (1–2), start failure (standby), common cause β (active), unit mean up and down times (study equipment or typed); or the typed states and transitions (mean time in hours)

Required fields:
- `markov_models.graph_json` (`study_spec`, captured `source`), `markov_models.result_json`, `reliability_studies.markov_model_id`; `failure_events` failed_at / restored_at of the study equipment

Permission:
`ram.view` (calculate), `ram.analyze` (save with the study)

Trend sense:
`up-good` for availability; `down-good` for unavailability and outages per year

Displayed:
- Reliability study — Markov tab (KPI tiles, state diagram, state probabilities)

Status:
Implemented (0.9.4)

---

# KPI-082

Nom:
Simulated availability of a redundancy (Petri net of a study)

Module:
Reliability (RAMS) — reliability study, Redundancy (Petri) tab

Description:
Monte Carlo play of a generated stochastic Petri net (IEC 62551) of n identical units (2–4), k needed, active or cold standby, shared repair crews, start failures and common cause, over a mission: mean availability with its P5 – P95 range, outages per year, mean outage duration, share of trials with no outage, crew occupancy and the share of time a failed unit waits for a crew. With an exponential life the Markov figure of the same architecture is shown as the reference. Inherent (planned maintenance excluded). Saved with the inputs, the seed and the result.

Formula:
- Event-driven simulation, all units new at t = 0; unit life exponential (mean up time) or the study Weibull fit (β, η); repair exponential of mean MDT, as good as new; no ageing in standby; a failed start goes to the repair queue (`study::availability::simulate_petri`).
- Availability = up time / mission per trial (mean, P5, P50, P95); outages per year = mean outages × 8,766 / mission; MDT = total down time / outages; mission reliability = share of trials with no outage; crew occupancy = busy crew hours / (crews × mission); waiting share = share of the mission with at least one failed unit waiting for a crew.
- Trials 500–10,000 (default 2,000), fixed seed (default 20261210); mission = study period hours, else 8,760.
- Common cause with a Weibull life: the independent part keeps the shape β with η / (1 − β_ccf) and the common cause is exponential of mean (mean life / β_ccf), so the long-run failure rate per unit is unchanged (the hazard at a given age is not split exactly).
- Bounds: mean times 0.1 h to 10,000,000 h, mission ≤ 1,000,000 h, seed ≤ 2^53 − 1, at most 5·10^7 expected events per simulation.

Inputs:
- Architecture, crews, start failure, common cause β, unit life (study fit, study equipment or typed), mean down time, mission, trials, seed

Required fields:
- `mc_models.graph_json` (`study_spec`, captured `source`), `mc_models.result_json`, `mc_models.trials`, `mc_models.seed`, `reliability_studies.mc_model_id`; study fit (β, η) and `failure_events` of the study equipment

Permission:
`ram.view` (simulate), `ram.analyze` (save with the study)

Trend sense:
`up-good` for availability and mission reliability; `down-good` for outages, down time and waiting share

Displayed:
- Reliability study — Redundancy (Petri) tab (KPI tiles, net drawing, Markov reference line)

Status:
Implemented (0.9.4)

---

# KPI-083

Nom:
PM self-approvals (Plans préventifs auto-approuvés)

Module:
Preventive maintenance — plan approval and version publish

Description:
PM plans approved, and PM plan versions published, without a second person in the period: the approval flagged "auto-approbation" or the publish flagged "auto-publication" (migration 308). Allowed only on sites whose plan rule is on (`pm.allow_self_approval`; where it was never set, `reliability.decisions.allow_self_approval`; a plant-wide plan only when every site allows it); 0 is expected elsewhere. Same reading as the permit and stock-count self-approvals (KPI-080).

Formula:
COUNT pm_plans WHERE self_approved = 1 AND approved_at in the period + COUNT pm_plan_versions WHERE self_published = 1 AND published_at in the period; previous = the period before.

Inputs:
- PM plan approvals and version publishes

Required fields:
- `pm_plans.self_approved`, `approved_at`, `approved_by_id`, `proposed_by_id`, `created_by_id`
- `pm_plan_versions.self_published`, `published_at`, `published_by_id`, `created_by_id`, `changed_by_id`

Permission:
`pm.view`

Trend sense:
up-bad

Derived metrics:
- Share of PM approvals made by a second person (four-eyes coverage) per site
- Plans approved before migration 308 (no proposer recorded): left to fall to 0 as plans are revised

Audit:
- Received PM changes applied without their author (`PM_CHANGE_AUTHOR_NOT_RECEIVED` audit events), refused ones (`PM_CHANGE_UNAUTHORISED` sync conflicts)

Displayed:
- Per site and for the current month on Settings, "Règles de travail" (KPI "Decisions made alone"); the plan detail shows who proposed, approved and published, with the self-approval flag

Status:
Partly implemented (current month on the rules page; no period comparison yet)

---

KPI Name:
Planning backlog (home cards and planning page)

Module:
Planning

Level:
Operational

Purpose:
Work waiting for a slot, ready or blocked: the same numbers on the planning page and on the home cards.

Formula:
COUNT schedule candidates without a held commitment, by `readiness_status` (`ready` / `blocked`); the home card « blocked work orders » counts the blocked candidates whose source is a work order. Only work still to be scheduled is counted, judged when the figure is read (`planning::queries`, one rule for the refresh, every backlog read, the « to commit » bars and the start of a commitment): a work order in a planning status and not cancelled; an occurrence not scheduled, started, completed, cancelled or missed whose work order is not started or done; a request approved and not converted. A preventive occurrence and the work order it carries count once: the order when it is in a planning status (and the last calculation knows it) or holds the job's slot, otherwise the occurrence (order draft or cancelled); a slot held by either removes both. A candidate left by an earlier calculation is not counted, and counts again if its source returns. Blocked work is always included (`include_resolved_conflicts`). The backlog is recalculated from the open work before it is counted for a person holding `plan.edit` plant-wide (planning page on opening; home cards on loading, using again a calculation under 60 s old, never on a change of period); anyone else reads the last calculation made on the PC.

Inputs:
- `schedule_candidates`, `scheduling_conflicts`, `schedule_commitments`, and their sources

Required fields:
- `schedule_candidates.source_type`, `source_id`, `readiness_status`

Permission:
`plan.view`

Trend sense:
up-bad (blocked)

Displayed:
- Planning page backlog, home « Depuis hier » and planner panel

Status:
Implemented

KPI Name:
Failure modes Pareto

Module:
Reliability

Level:
Tactical

Purpose:
Which failure modes cause the most failures, cost or downtime.

Formula:
Unplanned `failure_events` of the period grouped by failure mode; count, sum of work order / history cost, or sum of downtime hours. The mode is the value of the governed list `WORK.FAILURE_MODES` (`reference_values`); a failure without a mode, or holding an old id that is not in that list, counts as « no mode » and takes no other name.

Inputs:
- `failure_events`, `reference_values`, `work_orders.total_cost`, `wo_history_records` costs

Required fields:
- `failure_events.failure_mode_id`, `is_planned`

Permission:
As the failure mode Pareto read (reliability view)

Trend sense:
up-bad

Displayed:
- Role dashboards « Failure modes », reliability report (PDF, Excel)

Status:
Implemented

---

# KPI-084

Nom:
Decisions made alone (Décisions prises seul)

Module:
Requests, work orders, maintenance plans and purchases — Settings, "Règles de travail"

Description:
Per site and for the current month: requests approved or converted by the person who declared them, work orders verified by the person who did the work, maintenance plans approved and plan versions published by their author, and purchase requests and orders approved by their author. Possible only where the site's rule allows it (`di.allow_declarer_decision`, `wo.allow_self_verification`, `pm.allow_self_approval`, `inventory.allow_purchase_self_approval`), or before this version for older requests; 0 is expected elsewhere. A request or a work order counts once. A purchase belongs to no site: the plant's total is shown at every site. Same reading as the permit, stock-count and PM self-approvals (KPI-076, KPI-080, KPI-083).

Formula:
Requests: COUNT DISTINCT intervention_requests with an "approved" or "converted" review event of the month whose actor is the declarer.
Work orders: COUNT DISTINCT work_orders with a verification of the month made by someone who was its responsible, now or at an earlier finish, or has labour recorded on it (`wo::closeout::verifier_conflict`).
Plans: COUNT pm_plans self-approved + COUNT pm_plan_versions self-published in the month (KPI-083).
Purchases: COUNT requisitions with an approval event of the month made by their requester + COUNT purchase orders approved in the month by the person who ordered them.
The month starts at local midnight on this PC. Computed in Rust (`settings::self_decisions::this_month`); IPC `list_site_settings` (`self_decisions_this_month`).

Inputs:
- Request review events, work order verifications, plan approvals and publishes, purchase approvals

Required fields:
- `di_review_events.event_type`, `actor_id`, `acted_at`; `intervention_requests.submitter_id`, `org_node_id`
- `work_order_verifications.verified_by_id`, `verified_at`; `work_orders.primary_responsible_id`, `entity_id`
- `pm_plans.self_approved`, `approved_at`; `pm_plan_versions.self_published`, `published_at`
- `procurement_requisitions.requested_by_id`, its status events; `purchase_orders.ordered_by_id`, `approved_by_id`, `approved_at`

Permission:
`adm.settings`

Trend sense:
neutral where the rule is on (one manager alone is the intended use), up-bad elsewhere

Displayed:
- Settings › Règles de travail, next to each of the rules that count them (requests, verification, plans, purchases)

Status:
Implemented (0.9.5)

---

# KPI-085

Nom:
Contractor on-time rate

Module:
Personnel / External companies

Description:
Share of a contractor's closed work orders that were closed no later than their due day.

Formula:
COUNT orders of the company with `closed_at` on or before the due day ÷ COUNT orders of the company with a `closed_at` and a due day; cancelled orders excluded. Due day: the one a late order is judged on (`wo::backlog::wo_due_day_sql`, KPI of overdue work orders). Both days are the PC's days.

Inputs:
- `work_orders.external_company_id`, `closed_at`, `planned_end`, `planned_start`, status
- `pm_occurrences.due_at`, `window_end_at` of the linked plan date

Required fields:
- `work_orders.external_company_id`, `closed_at`

Permission:
`per.view`

Displayed:
- Personnel › External companies, each company card

Status:
Implemented (0.9.5)

---

# KPI-086

Nom:
Activity per day

Module:
Home / Analytics

Description:
Requests, work order closures and preventive due dates, day by day.

Formula:
Per day of this PC: COUNT requests (home: `submitted_at`; analytics: `created_at`), COUNT work orders with status closed by `closed_at`, COUNT PM occurrences by due day (PM due-day rule, `pm::due_day`; the home chart leaves cancelled ones out).

Inputs:
- `intervention_requests.submitted_at`, `created_at`
- `work_orders.closed_at`, status
- `pm_occurrences.due_at`, `status`

Required fields:
- the timestamps above

Permission:
`di.view`, `ot.view`, `pm.view` (each series on its own; analytics also needs `rep.view`)

Displayed:
- Home, activity chart. `get_analytics_executive_dashboard` returns the same series (`workload_days`); no screen draws it.

Status:
Implemented (0.9.5)

---
