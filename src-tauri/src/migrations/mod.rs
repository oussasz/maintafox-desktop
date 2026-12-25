use sea_orm_migration::prelude::*;

mod m20260401_000001_system_tables;
mod m20260401_000002_user_tables;
mod m20260401_000008_backup_tables;
mod m20260401_000010_asset_registry_core;
mod m20260401_000011_asset_lifecycle_meter_docs;
mod m20260401_000012_asset_import_and_audit;
mod m20260401_000013_reference_domains_core;
mod m20260401_000014_reference_governance_maps;
mod m20260401_000015_reference_aliases_and_imports;
mod m20260401_000017_di_domain_core;
mod m20260401_000018_di_review_events;
mod m20260401_000019_di_attachments_sla;
mod m20260401_000020_di_change_events;
mod m20260402_000003_reference_domains;
mod m20260402_000004_org_schema;
mod m20260402_000005_equipment_schema;
mod m20260402_000006_teams_and_skills;
mod m20260404_000007_settings_tables;
mod m20260406_000009_org_audit_trail;
mod m20260408_000021_org_node_type_color;
mod m20260409_000022_wo_domain_core;
mod m20260410_000023_wo_execution_sub_entities;
mod m20260410_000024_wo_shift_column;
mod m20260410_000025_wo_closeout_and_attachments;
mod m20260411_000026_wo_change_events;
mod m20260411_000027_wo_conclusion_column;
mod m20260412_000028_rbac_scope_model;
mod m20260412_000029_permission_catalog;
mod m20260412_000030_admin_change_events;
mod m20260412_000031_rbac_settings_and_lockout;
mod m20260413_000032_rbac_hardening;
mod m20260413_000033_password_policy_settings;
mod m20260414_000038_audit_events_integer_pk;
mod m20260415_000039_personnel_core;
mod m20260416_000040_personnel_readiness;
mod m20260417_000041_inventory_core;
mod m20260418_000043_inventory_movements_reservations;
mod m20260419_000044_inventory_item_master_hardening;
mod m20260420_000045_inventory_procurement_repairable_backbone;
mod m20260421_000046_inventory_cycle_count_and_reconciliation_controls;
mod m20260422_000047_inventory_valuation_cost_provenance;
mod m20260423_000048_pm_strategy_core;
mod m20260424_000049_equipment_status_code_normalization;
mod m20260425_000050_pm_occurrence_governance;
mod m20260426_000051_pm_execution_followup_notifications;
mod m20260427_000052_planning_core;
mod m20260428_000053_planning_capacity_commitment;
mod m20260429_000054_planning_breakins_notifications;
mod m20260430_000055_budget_baseline_core;
mod m20260501_000056_budget_actuals_commitments_forecasts;
mod m20260502_000057_budget_variance_erp_alignment;
mod m20260503_000058_budget_controls_alerting_reporting;
mod m20260504_000059_sync_envelope_contracts;
mod m20260505_000060_sync_conflicts_and_replay_workflows;
mod m20260506_000061_sync_repair_and_observability;
mod m20260507_000062_entitlement_envelopes_and_cache;
mod m20260508_000063_machine_activation_and_offline_policy;
mod m20260509_000064_license_enforcement_matrix_and_actions;
mod m20260510_000065_licensing_security_and_trace_chain;
mod m20260511_000066_vendor_console_permissions;
mod m20260608_000121_grant_ram_analyze_admin_roles;
mod m20260615_000067_permit_domain_core;
mod m20260616_000068_permit_lifecycle_subentities;
mod m20260617_000069_work_orders_requires_permit;
mod m20260618_000070_qualification_schema;
mod m20260619_000071_loto_card_print_jobs;
mod m20260620_000072_training_sessions_attendance_ack;
mod m20260621_000073_inspection_rounds_core;
mod m20260622_000074_personnel_readiness_snapshots;
mod m20260623_000075_training_expiry_alert_events;
mod m20260624_000076_inspection_field_execution;
mod m20260625_000077_inspection_anomaly_routing;
mod m20260626_000078_inspection_reliability_signals;
mod m20260627_000079_budget_entity_sync_ids;
mod m20260628_000080_erp_export_batches_integration_exceptions;
mod m20260629_000081_failure_taxonomy;
mod m20260630_000082_failure_events_and_cost_of_failure_view;
mod m20260701_000083_runtime_exposure_and_kpi_snapshots;
mod m20260702_000084_ram_data_quality_view_and_dismissals;
mod m20260703_000085_closeout_validation_policies;
mod m20260704_000086_data_integrity_findings;
mod m20260705_000087_analytics_contract_versions;
mod m20260706_000088_reliability_kpi_analysis_input_metadata;
mod m20260707_000089_computation_jobs;
mod m20260708_000090_kpi_snapshot_plot_payload;
mod m20260709_000091_fmeca_rcm_weibull;
mod m20260710_000092_fta_rbd_event_tree;
mod m20260711_000093_markov_mc_guardrails;
mod m20260712_000094_ram_expert_sign_off;
mod m20260713_000095_user_dashboard_layouts;
mod m20260714_000096_report_library_schedules;
mod m20260715_000097_ram_ishikawa_diagrams;
mod m20260716_000098_ram_rca_links;
mod m20260717_000099_library_documents;
mod m20260718_000100_asset_photos;
mod m20260719_000101_grant_sync_view_for_ram_roles;
mod m20260720_000102_urgency_levels_reference_metadata;
mod m20260721_000103_equipment_taxonomy_reference_domains;
mod m20260722_000104_grant_sync_permissions_admin_roles;
mod m20260723_000105_user_account_contact_fields;
mod m20260724_000106_user_account_email_uniqueness;
mod m20260725_000107_user_scope_assignments_unique_active_only;
mod m20260726_000108_trusted_devices_user_fingerprint_unique;
mod m20260727_000109_unlock_operator_supervisor_roles;
mod m20260728_000110_di_reference_domains;
mod m20260728_000131_work_delay_reasons_reference;
mod m20260728_000132_wo_plan_vs_actual;
mod m20260729_000111_di_intake_submit_permissions;
mod m20260729_000133_unify_wo_code_prefix_ot;
mod m20260729_000134_inventory_transaction_reason_code;
mod m20260729_000137_rbac_permission_normalization;
mod m20260730_000112_di_screen_triage_refactor;
mod m20260730_000135_inventory_procurement_maturity;
mod m20260731_000113_equipment_rams_profile;
mod m20260731_000136_supplier_contacts_po_eta_repairable;
mod m20260801_000114_unify_failure_modes_reference;
mod m20260802_000115_fmeca_item_parts_suggestions;
mod m20260803_000116_backfill_equipment_rams_defaults;
mod m20260804_000117_reliability_benchmarks_and_policies;
mod m20260805_000118_closeout_fmeca_parts_policy;
mod m20260805_000119_block_injected_runtime_exposure_in_activated_mode;
mod m20260805_000120_closeout_fmeca_override_policy_controls;
mod m20260806_000122_equipment_family_subfamily_refs;
mod m20260807_000123_reference_governance_category;
mod m20260808_000124_org_schedule_class_reference;
mod m20260809_000125_org_nodes_structure_model_scope;
mod m20260810_000126_heal_org_nodes_structure_model_id;
mod m20260811_000127_org_nodes_require_structure_model_id;
mod m20260812_000128_di_request_type;
mod m20260813_000129_di_sla_immutable_snapshot;
mod m20260814_000130_wo_lifecycle_redesign;
mod m20260815_000138_personnel_create_platform;
mod m20260816_000139_di_lifecycle_disposition;
mod m20260820_000140_personnel_crew_ssot;
mod m20260821_000141_crew_fk_followup;
mod m20260821_000142_team_crest_identity;
mod m20260822_000143_wo_assigned_team_id;
mod m20260822_000144_pm_assigned_team_id;
mod m20260822_000145_di_drop_review_team_id;
mod m20260823_000146_di_equipment_id;
mod m20260824_000147_pm_generation_autopilot;
mod m20260825_000148_universal_sync_identity;
mod m20260826_000149_report_artifacts;
mod m20260826_000150_user_analytics_dashboard_layouts;
mod m20260901_000034_notification_core;
mod m20261001_000035_archive_core;
mod m20261010_000151_finance_approval_rights;
mod m20261010_000160_sync_foundations_v2;
mod m20261011_000161_sync_transport_v2;
mod m20261011_000162_sync_capture_identity;
mod m20261011_000163_pm_due_basis_meter_sync_id;
mod m20261011_000164_legacy_users_fk_to_user_accounts;
mod m20261011_000165_sync_media_downloads;
mod m20261011_000166_sync_code_clash_conflicts;
mod m20261011_000167_sync_history_ids;
mod m20261011_000168_sync_inbox_scale;
mod m20261011_000169_permit_isolation_removal_verifier;
mod m20261011_000170_reliability_censoring_and_availability;
mod m20261012_000171_inspection_field_runner;
mod m20261012_000172_rcm_fmeca_pm_loop;
mod m20261012_000173_audit_hash_chain;
mod m20261012_000174_unit_conversions;
pub(crate) mod m20261012_000175_wo_lifecycle_facts;
mod m20261012_000176_notification_daily_digest;
mod m20261014_000178_wo_failure_coding_reference;
mod m20261014_000179_reliability_studies;
mod m20261014_000180_reliability_study_models;
mod m20261014_000182_pm_windows_fanout_timing;
mod m20261014_000183_meter_lifetime;
mod m20261014_000184_inventory_lots_fx_periods_approvals;
mod m20261014_000185_asset_spares_criticality;
mod m20261014_000190_wo_labor_personnel;
mod m20261014_000191_qualification_requirements;
mod m20261014_000192_work_calendar_holidays;
mod m20261014_000193_cert_expiry_routing;
mod m20261015_000186_wo_cost_settlement;
mod m20261015_000187_wo_settlement_labor_snapshot;
mod m20261015_000194_inspection_schedules;
mod m20261015_000195_inspection_round_scheduling;
mod m20261015_000196_reference_domain_audience;
mod m20261015_000197_schedule_class_timetables;
mod m20261015_000198_shared_urgency_and_wo_natures;
mod m20261015_000199_shared_failure_symptoms;
pub(crate) mod m20261015_000200_pm_follow_up_corrective_and_governed_lists;
pub(crate) mod m20261015_000201_governed_units_of_measure;
mod m20261015_000202_wo_shift_from_timetable;
pub(crate) mod m20261015_000204_entered_units_on_receipts_and_issues;
mod m20261016_000205_commitment_planned_labor;
mod m20261016_000206_planned_crew_size;
mod m20261016_000208_notification_inbox;
mod m20261016_000209_notification_subscriptions;
mod m20261017_000207_crew_size_bounds;
mod m20261017_000210_commitment_person_hours;
mod m20261017_000211_planning_window_equipment;
pub(crate) mod m20261017_000212_weekly_schedules;
mod m20261017_000213_settings_change_values;
mod m20261017_000214_currency_reference_list;
mod m20261017_000217_di_decision_reasons;
mod m20261017_000218_di_transition_log_index;
mod m20261017_000221_fmeca_item_review_required;
mod m20261017_000222_decision_site;
mod m20261017_000225_permit_energy_isolation_lists;
mod m20261017_000226_pm_reason_lists;
mod m20261017_000227_site_settings;
mod m20261017_000228_personnel_document_lists;
mod m20261018_000229_legacy_list_values;
mod m20261018_000230_wo_requires_shutdown;
mod m20261018_000231_part_lines_required;
mod m20261018_000232_inventory_count_tolerances;
mod m20261018_000233_wo_permit_rule_flag;
mod m20261018_000235_permit_handover_signer_roles;
mod m20261018_000236_permit_three_person_removal;
mod m20261018_000237_ram_quality_view_trimmed_nature;
mod m20261019_000238_permit_type_three_person_author;
mod m20261019_000239_permit_handover_starter_roles;
mod m20261019_000240_permit_type_isolation_author;
mod m20261019_000241_permit_loto_isolation_restored;
mod m20261019_000242_wo_transition_remaining_hours;
mod m20261019_000243_permit_isolation_cancel;
mod m20261019_000248_admin_recovery_codes;
mod m20261020_000244_permit_four_eyes;
mod m20261020_000245_legacy_site_assignment;
mod m20261020_000246_received_rule_notice;
mod m20261020_000249_permit_lock_removal;
mod m20261020_000250_audit_chain_stubs;
/// The stubs migration 250 writes for older kept audit events (`audit::chain` tests).
#[cfg(test)]
pub(crate) fn audit_chain_stubs_backfill_sql() -> String {
    m20261020_000250_audit_chain_stubs::backfill_sql()
}
mod m20261020_000251_stock_negative_reviews;
mod m20261022_000252_sync_wait_reasons;
mod m20261022_000253_pm_plan_code_clash;
pub(crate) mod m20261022_000254_pm_version_number_not_unique;
mod m20261022_000255_wo_permit_safety_origin;
mod m20261022_000256_wo_task_outcome_evidence;
mod m20261022_000257_stock_reserved_dirty;
mod m20261023_000259_inventory_count_four_eyes;
mod m20261025_000260_break_in_signature;
mod m20261025_000261_user_credential_authors;
mod m20261025_000262_delegation_policy_author;
mod m20261026_000263_availability_block_version;
pub(crate) mod m20261026_000264_reliability_decision_seal;
mod m20261026_000265_retired_equipment_reviews;
mod m20261029_000266_mobile_phone_enrolled_notice;
mod m20261101_000036_activity_audit_log;
mod m20261101_000270_meter_reading_cancellation;
mod m20261102_000267_role_models;
pub(crate) mod m20261102_000268_org_root_level_label;
mod m20261102_000269_procurement_approval_rights;
mod m20261104_000271_role_models_receipt;
mod m20261104_000272_permit_cancel_reason;
mod m20261104_000273_bulk_import;
mod m20261104_000274_permit_type_work_at_height;
mod m20261104_000275_wo_parts_to_issue;
mod m20261104_000277_wo_depannage;
mod m20261104_000278_permit_rule_critical_asset;
mod m20261104_000279_wo_required_permit_types;
mod m20261106_000282_di_safety_alert;
mod m20261106_000283_permit_isolation_zero_energy;
mod m20261110_000286_wo_history_records;
mod m20261111_000287_library_document_control;
mod m20261111_000288_library_document_versions;
mod m20261111_000289_asset_condition_and_repeat_failures;
mod m20261111_000290_permit_safety_content;
mod m20261111_000291_non_stock_wo_purchase;
mod m20261111_000292_pm_plan_coverage;
mod m20261111_000293_contractors_returns;
mod m20261111_000294_permit_workers;
mod m20261113_000296_wo_warranty_claim;
mod m20261113_000297_sync_user_signing;
mod m20261118_000298_weekly_automatic_freeze_time;
mod m20261201_000037_observability_permissions;
mod m20261201_000299_reliability_study_method;
mod m20261204_000300_permit_type_name_ar;
mod m20261205_000301_failure_restore_source;
mod m20261205_000302_reliability_study_revision;
mod m20261209_000303_messaging;
pub(crate) mod m20261210_000304_work_order_real_failure;
mod m20261210_000305_reliability_study_availability_models;
mod m20261211_000306_reliability_study_sif;
pub(crate) mod m20261211_000307_failure_coding_duplicates;
mod m20261211_000308_pm_four_eyes_authors;
mod m20261211_000309_wo_line_authors;
mod m20261222_000310_signing_carried_passwords;
mod m20261224_000311_new_request_notice;
pub(crate) mod m20261224_000312_technician_model_phone_rights;
mod m20261225_000313_pm_occurrence_order_index;
mod m_test;

pub struct Migrator;

#[async_trait::async_trait]
impl MigratorTrait for Migrator {
    fn migrations() -> Vec<Box<dyn MigrationTrait>> {
        vec![
            Box::new(m20260401_000001_system_tables::Migration),
            Box::new(m20260401_000002_user_tables::Migration),
            Box::new(m20260402_000003_reference_domains::Migration),
            Box::new(m20260402_000004_org_schema::Migration),
            Box::new(m20260402_000005_equipment_schema::Migration),
            Box::new(m20260402_000006_teams_and_skills::Migration),
            Box::new(m20260404_000007_settings_tables::Migration),
            Box::new(m20260401_000008_backup_tables::Migration),
            Box::new(m20260406_000009_org_audit_trail::Migration),
            Box::new(m20260401_000010_asset_registry_core::Migration),
            Box::new(m20260401_000011_asset_lifecycle_meter_docs::Migration),
            Box::new(m20260401_000012_asset_import_and_audit::Migration),
            Box::new(m20260401_000013_reference_domains_core::Migration),
            Box::new(m20260401_000014_reference_governance_maps::Migration),
            Box::new(m20260401_000015_reference_aliases_and_imports::Migration),
            Box::new(m20260401_000017_di_domain_core::Migration),
            Box::new(m20260401_000018_di_review_events::Migration),
            Box::new(m20260401_000019_di_attachments_sla::Migration),
            Box::new(m20260401_000020_di_change_events::Migration),
            Box::new(m20260408_000021_org_node_type_color::Migration),
            Box::new(m20260409_000022_wo_domain_core::Migration),
            Box::new(m20260410_000023_wo_execution_sub_entities::Migration),
            Box::new(m20260410_000024_wo_shift_column::Migration),
            Box::new(m20260410_000025_wo_closeout_and_attachments::Migration),
            Box::new(m20260411_000026_wo_change_events::Migration),
            Box::new(m20260411_000027_wo_conclusion_column::Migration),
            Box::new(m20260412_000028_rbac_scope_model::Migration),
            Box::new(m20260412_000029_permission_catalog::Migration),
            Box::new(m20260412_000030_admin_change_events::Migration),
            Box::new(m20260412_000031_rbac_settings_and_lockout::Migration),
            Box::new(m20260413_000032_rbac_hardening::Migration),
            Box::new(m20260413_000033_password_policy_settings::Migration),
            Box::new(m20260901_000034_notification_core::Migration),
            Box::new(m20261001_000035_archive_core::Migration),
            Box::new(m20261101_000036_activity_audit_log::Migration),
            Box::new(m20261201_000037_observability_permissions::Migration),
            Box::new(m20260414_000038_audit_events_integer_pk::Migration),
            Box::new(m20260415_000039_personnel_core::Migration),
            Box::new(m20260416_000040_personnel_readiness::Migration),
            Box::new(m20260417_000041_inventory_core::Migration),
            Box::new(m20260418_000043_inventory_movements_reservations::Migration),
            Box::new(m20260419_000044_inventory_item_master_hardening::Migration),
            Box::new(m20260420_000045_inventory_procurement_repairable_backbone::Migration),
            Box::new(m20260421_000046_inventory_cycle_count_and_reconciliation_controls::Migration),
            Box::new(m20260422_000047_inventory_valuation_cost_provenance::Migration),
            Box::new(m20260423_000048_pm_strategy_core::Migration),
            Box::new(m20260424_000049_equipment_status_code_normalization::Migration),
            Box::new(m20260425_000050_pm_occurrence_governance::Migration),
            Box::new(m20260426_000051_pm_execution_followup_notifications::Migration),
            Box::new(m20260427_000052_planning_core::Migration),
            Box::new(m20260428_000053_planning_capacity_commitment::Migration),
            Box::new(m20260429_000054_planning_breakins_notifications::Migration),
            Box::new(m20260430_000055_budget_baseline_core::Migration),
            Box::new(m20260501_000056_budget_actuals_commitments_forecasts::Migration),
            Box::new(m20260502_000057_budget_variance_erp_alignment::Migration),
            Box::new(m20260503_000058_budget_controls_alerting_reporting::Migration),
            Box::new(m20260504_000059_sync_envelope_contracts::Migration),
            Box::new(m20260505_000060_sync_conflicts_and_replay_workflows::Migration),
            Box::new(m20260506_000061_sync_repair_and_observability::Migration),
            Box::new(m20260507_000062_entitlement_envelopes_and_cache::Migration),
            Box::new(m20260508_000063_machine_activation_and_offline_policy::Migration),
            Box::new(m20260509_000064_license_enforcement_matrix_and_actions::Migration),
            Box::new(m20260510_000065_licensing_security_and_trace_chain::Migration),
            Box::new(m20260511_000066_vendor_console_permissions::Migration),
            Box::new(m20260615_000067_permit_domain_core::Migration),
            Box::new(m20260616_000068_permit_lifecycle_subentities::Migration),
            Box::new(m20260617_000069_work_orders_requires_permit::Migration),
            Box::new(m20260618_000070_qualification_schema::Migration),
            Box::new(m20260619_000071_loto_card_print_jobs::Migration),
            Box::new(m20260620_000072_training_sessions_attendance_ack::Migration),
            Box::new(m20260621_000073_inspection_rounds_core::Migration),
            Box::new(m20260622_000074_personnel_readiness_snapshots::Migration),
            Box::new(m20260623_000075_training_expiry_alert_events::Migration),
            Box::new(m20260624_000076_inspection_field_execution::Migration),
            Box::new(m20260625_000077_inspection_anomaly_routing::Migration),
            Box::new(m20260626_000078_inspection_reliability_signals::Migration),
            Box::new(m20260627_000079_budget_entity_sync_ids::Migration),
            Box::new(m20260628_000080_erp_export_batches_integration_exceptions::Migration),
            Box::new(m20260629_000081_failure_taxonomy::Migration),
            Box::new(m20260630_000082_failure_events_and_cost_of_failure_view::Migration),
            Box::new(m20260701_000083_runtime_exposure_and_kpi_snapshots::Migration),
            Box::new(m20260702_000084_ram_data_quality_view_and_dismissals::Migration),
            Box::new(m20260703_000085_closeout_validation_policies::Migration),
            Box::new(m20260704_000086_data_integrity_findings::Migration),
            Box::new(m20260705_000087_analytics_contract_versions::Migration),
            Box::new(m20260706_000088_reliability_kpi_analysis_input_metadata::Migration),
            Box::new(m20260707_000089_computation_jobs::Migration),
            Box::new(m20260708_000090_kpi_snapshot_plot_payload::Migration),
            Box::new(m20260709_000091_fmeca_rcm_weibull::Migration),
            Box::new(m20260710_000092_fta_rbd_event_tree::Migration),
            Box::new(m20260711_000093_markov_mc_guardrails::Migration),
            Box::new(m20260712_000094_ram_expert_sign_off::Migration),
            Box::new(m20260713_000095_user_dashboard_layouts::Migration),
            Box::new(m20260714_000096_report_library_schedules::Migration),
            Box::new(m20260715_000097_ram_ishikawa_diagrams::Migration),
            Box::new(m20260716_000098_ram_rca_links::Migration),
            Box::new(m20260717_000099_library_documents::Migration),
            Box::new(m20260718_000100_asset_photos::Migration),
            Box::new(m20260719_000101_grant_sync_view_for_ram_roles::Migration),
            Box::new(m20260720_000102_urgency_levels_reference_metadata::Migration),
            Box::new(m20260721_000103_equipment_taxonomy_reference_domains::Migration),
            Box::new(m20260722_000104_grant_sync_permissions_admin_roles::Migration),
            Box::new(m20260723_000105_user_account_contact_fields::Migration),
            Box::new(m20260724_000106_user_account_email_uniqueness::Migration),
            Box::new(m20260725_000107_user_scope_assignments_unique_active_only::Migration),
            Box::new(m20260726_000108_trusted_devices_user_fingerprint_unique::Migration),
            Box::new(m20260727_000109_unlock_operator_supervisor_roles::Migration),
            Box::new(m20260728_000110_di_reference_domains::Migration),
            Box::new(m20260729_000111_di_intake_submit_permissions::Migration),
            Box::new(m20260730_000112_di_screen_triage_refactor::Migration),
            Box::new(m20260731_000113_equipment_rams_profile::Migration),
            Box::new(m20260801_000114_unify_failure_modes_reference::Migration),
            Box::new(m20260802_000115_fmeca_item_parts_suggestions::Migration),
            Box::new(m20260803_000116_backfill_equipment_rams_defaults::Migration),
            Box::new(m20260804_000117_reliability_benchmarks_and_policies::Migration),
            Box::new(m20260805_000118_closeout_fmeca_parts_policy::Migration),
            Box::new(m20260805_000119_block_injected_runtime_exposure_in_activated_mode::Migration),
            Box::new(m20260805_000120_closeout_fmeca_override_policy_controls::Migration),
            Box::new(m20260608_000121_grant_ram_analyze_admin_roles::Migration),
            Box::new(m20260806_000122_equipment_family_subfamily_refs::Migration),
            Box::new(m20260807_000123_reference_governance_category::Migration),
            Box::new(m20260808_000124_org_schedule_class_reference::Migration),
            Box::new(m20260809_000125_org_nodes_structure_model_scope::Migration),
            Box::new(m20260810_000126_heal_org_nodes_structure_model_id::Migration),
            Box::new(m20260811_000127_org_nodes_require_structure_model_id::Migration),
            Box::new(m20260812_000128_di_request_type::Migration),
            Box::new(m20260813_000129_di_sla_immutable_snapshot::Migration),
            Box::new(m20260814_000130_wo_lifecycle_redesign::Migration),
            Box::new(m20260728_000131_work_delay_reasons_reference::Migration),
            Box::new(m20260728_000132_wo_plan_vs_actual::Migration),
            Box::new(m20260729_000133_unify_wo_code_prefix_ot::Migration),
            Box::new(m20260729_000134_inventory_transaction_reason_code::Migration),
            Box::new(m20260730_000135_inventory_procurement_maturity::Migration),
            Box::new(m20260731_000136_supplier_contacts_po_eta_repairable::Migration),
            Box::new(m20260729_000137_rbac_permission_normalization::Migration),
            Box::new(m20260815_000138_personnel_create_platform::Migration),
            Box::new(m20260816_000139_di_lifecycle_disposition::Migration),
            Box::new(m20260820_000140_personnel_crew_ssot::Migration),
            Box::new(m20260821_000141_crew_fk_followup::Migration),
            Box::new(m20260821_000142_team_crest_identity::Migration),
            Box::new(m20260822_000143_wo_assigned_team_id::Migration),
            Box::new(m20260822_000144_pm_assigned_team_id::Migration),
            Box::new(m20260822_000145_di_drop_review_team_id::Migration),
            Box::new(m20260823_000146_di_equipment_id::Migration),
            Box::new(m20260824_000147_pm_generation_autopilot::Migration),
            Box::new(m20260825_000148_universal_sync_identity::Migration),
            Box::new(m20260826_000149_report_artifacts::Migration),
            Box::new(m20260826_000150_user_analytics_dashboard_layouts::Migration),
            Box::new(m20261010_000151_finance_approval_rights::Migration),
            Box::new(m20261010_000160_sync_foundations_v2::Migration),
            Box::new(m20261011_000161_sync_transport_v2::Migration),
            Box::new(m20261011_000162_sync_capture_identity::Migration),
            Box::new(m20261011_000163_pm_due_basis_meter_sync_id::Migration),
            Box::new(m20261011_000164_legacy_users_fk_to_user_accounts::Migration),
            Box::new(m20261011_000165_sync_media_downloads::Migration),
            Box::new(m20261011_000166_sync_code_clash_conflicts::Migration),
            Box::new(m20261011_000167_sync_history_ids::Migration),
            Box::new(m20261011_000168_sync_inbox_scale::Migration),
            Box::new(m20261011_000169_permit_isolation_removal_verifier::Migration),
            Box::new(m20261011_000170_reliability_censoring_and_availability::Migration),
            Box::new(m20261012_000171_inspection_field_runner::Migration),
            Box::new(m20261012_000172_rcm_fmeca_pm_loop::Migration),
            Box::new(m20261012_000173_audit_hash_chain::Migration),
            Box::new(m20261012_000174_unit_conversions::Migration),
            Box::new(m20261012_000175_wo_lifecycle_facts::Migration),
            Box::new(m20261012_000176_notification_daily_digest::Migration),
            Box::new(m20261014_000178_wo_failure_coding_reference::Migration),
            Box::new(m20261014_000179_reliability_studies::Migration),
            Box::new(m20261014_000180_reliability_study_models::Migration),
            Box::new(m20261014_000182_pm_windows_fanout_timing::Migration),
            Box::new(m20261014_000183_meter_lifetime::Migration),
            Box::new(m20261014_000184_inventory_lots_fx_periods_approvals::Migration),
            Box::new(m20261014_000185_asset_spares_criticality::Migration),
            Box::new(m20261015_000186_wo_cost_settlement::Migration),
            Box::new(m20261015_000187_wo_settlement_labor_snapshot::Migration),
            Box::new(m20261014_000190_wo_labor_personnel::Migration),
            Box::new(m20261014_000191_qualification_requirements::Migration),
            Box::new(m20261014_000192_work_calendar_holidays::Migration),
            Box::new(m20261014_000193_cert_expiry_routing::Migration),
            Box::new(m_test::Migration),
            Box::new(m20261015_000194_inspection_schedules::Migration),
            Box::new(m20261015_000195_inspection_round_scheduling::Migration),
            Box::new(m20261015_000196_reference_domain_audience::Migration),
            Box::new(m20261015_000197_schedule_class_timetables::Migration),
            Box::new(m20261015_000198_shared_urgency_and_wo_natures::Migration),
            Box::new(m20261015_000199_shared_failure_symptoms::Migration),
            Box::new(m20261015_000200_pm_follow_up_corrective_and_governed_lists::Migration),
            Box::new(m20261015_000201_governed_units_of_measure::Migration),
            Box::new(m20261015_000202_wo_shift_from_timetable::Migration),
            Box::new(m20261015_000204_entered_units_on_receipts_and_issues::Migration),
            Box::new(m20261016_000205_commitment_planned_labor::Migration),
            Box::new(m20261016_000206_planned_crew_size::Migration),
            Box::new(m20261017_000207_crew_size_bounds::Migration),
            Box::new(m20261016_000208_notification_inbox::Migration),
            Box::new(m20261016_000209_notification_subscriptions::Migration),
            Box::new(m20261017_000210_commitment_person_hours::Migration),
            Box::new(m20261017_000211_planning_window_equipment::Migration),
            Box::new(m20261017_000212_weekly_schedules::Migration),
            Box::new(m20261017_000213_settings_change_values::Migration),
            Box::new(m20261017_000214_currency_reference_list::Migration),
            Box::new(m20261017_000217_di_decision_reasons::Migration),
            Box::new(m20261017_000218_di_transition_log_index::Migration),
            Box::new(m20261017_000221_fmeca_item_review_required::Migration),
            Box::new(m20261017_000222_decision_site::Migration),
            Box::new(m20261017_000225_permit_energy_isolation_lists::Migration),
            Box::new(m20261017_000226_pm_reason_lists::Migration),
            Box::new(m20261017_000227_site_settings::Migration),
            Box::new(m20261017_000228_personnel_document_lists::Migration),
            Box::new(m20261018_000229_legacy_list_values::Migration),
            Box::new(m20261018_000230_wo_requires_shutdown::Migration),
            Box::new(m20261018_000231_part_lines_required::Migration),
            Box::new(m20261018_000232_inventory_count_tolerances::Migration),
            Box::new(m20261018_000233_wo_permit_rule_flag::Migration),
            Box::new(m20261018_000235_permit_handover_signer_roles::Migration),
            Box::new(m20261018_000236_permit_three_person_removal::Migration),
            Box::new(m20261018_000237_ram_quality_view_trimmed_nature::Migration),
            Box::new(m20261019_000238_permit_type_three_person_author::Migration),
            Box::new(m20261019_000239_permit_handover_starter_roles::Migration),
            Box::new(m20261019_000240_permit_type_isolation_author::Migration),
            Box::new(m20261019_000241_permit_loto_isolation_restored::Migration),
            Box::new(m20261019_000242_wo_transition_remaining_hours::Migration),
            Box::new(m20261019_000243_permit_isolation_cancel::Migration),
            Box::new(m20261020_000244_permit_four_eyes::Migration),
            Box::new(m20261020_000246_received_rule_notice::Migration),
            Box::new(m20261019_000248_admin_recovery_codes::Migration),
            Box::new(m20261020_000245_legacy_site_assignment::Migration),
            Box::new(m20261020_000249_permit_lock_removal::Migration),
            Box::new(m20261020_000250_audit_chain_stubs::Migration),
            Box::new(m20261020_000251_stock_negative_reviews::Migration),
            Box::new(m20261022_000252_sync_wait_reasons::Migration),
            Box::new(m20261022_000253_pm_plan_code_clash::Migration),
            Box::new(m20261022_000254_pm_version_number_not_unique::Migration),
            Box::new(m20261022_000255_wo_permit_safety_origin::Migration),
            Box::new(m20261022_000256_wo_task_outcome_evidence::Migration),
            Box::new(m20261022_000257_stock_reserved_dirty::Migration),
            Box::new(m20261023_000259_inventory_count_four_eyes::Migration),
            Box::new(m20261025_000261_user_credential_authors::Migration),
            Box::new(m20261025_000262_delegation_policy_author::Migration),
            Box::new(m20261025_000260_break_in_signature::Migration),
            Box::new(m20261026_000263_availability_block_version::Migration),
            Box::new(m20261026_000264_reliability_decision_seal::Migration),
            Box::new(m20261026_000265_retired_equipment_reviews::Migration),
            Box::new(m20261029_000266_mobile_phone_enrolled_notice::Migration),
            Box::new(m20261102_000268_org_root_level_label::Migration),
            Box::new(m20261102_000267_role_models::Migration),
            Box::new(m20261102_000269_procurement_approval_rights::Migration),
            Box::new(m20261101_000270_meter_reading_cancellation::Migration),
            Box::new(m20261104_000271_role_models_receipt::Migration),
            Box::new(m20261104_000272_permit_cancel_reason::Migration),
            Box::new(m20261104_000273_bulk_import::Migration),
            Box::new(m20261104_000274_permit_type_work_at_height::Migration),
            Box::new(m20261104_000275_wo_parts_to_issue::Migration),
            Box::new(m20261104_000278_permit_rule_critical_asset::Migration),
            Box::new(m20261104_000279_wo_required_permit_types::Migration),
            Box::new(m20261106_000282_di_safety_alert::Migration),
            Box::new(m20261106_000283_permit_isolation_zero_energy::Migration),
            Box::new(m20261111_000287_library_document_control::Migration),
            Box::new(m20261111_000288_library_document_versions::Migration),
            Box::new(m20261111_000289_asset_condition_and_repeat_failures::Migration),
            Box::new(m20261111_000292_pm_plan_coverage::Migration),
            Box::new(m20261104_000277_wo_depannage::Migration),
            Box::new(m20261110_000286_wo_history_records::Migration),
            Box::new(m20261111_000290_permit_safety_content::Migration),
            Box::new(m20261111_000291_non_stock_wo_purchase::Migration),
            Box::new(m20261111_000293_contractors_returns::Migration),
            Box::new(m20261111_000294_permit_workers::Migration),
            Box::new(m20261113_000296_wo_warranty_claim::Migration),
            Box::new(m20261113_000297_sync_user_signing::Migration),
            Box::new(m20261118_000298_weekly_automatic_freeze_time::Migration),
            Box::new(m20261201_000299_reliability_study_method::Migration),
            Box::new(m20261204_000300_permit_type_name_ar::Migration),
            Box::new(m20261205_000301_failure_restore_source::Migration),
            Box::new(m20261205_000302_reliability_study_revision::Migration),
            Box::new(m20261209_000303_messaging::Migration),
            Box::new(m20261210_000304_work_order_real_failure::Migration),
            Box::new(m20261210_000305_reliability_study_availability_models::Migration),
            Box::new(m20261211_000306_reliability_study_sif::Migration),
            Box::new(m20261211_000307_failure_coding_duplicates::Migration),
            Box::new(m20261211_000308_pm_four_eyes_authors::Migration),
            Box::new(m20261211_000309_wo_line_authors::Migration),
            Box::new(m20261222_000310_signing_carried_passwords::Migration),
            Box::new(m20261224_000311_new_request_notice::Migration),
            Box::new(m20261224_000312_technician_model_phone_rights::Migration),
            Box::new(m20261225_000313_pm_occurrence_order_index::Migration),
        ]
    }
}
