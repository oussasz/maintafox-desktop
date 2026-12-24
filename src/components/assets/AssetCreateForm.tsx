/**
 * AssetCreateForm.tsx
 *
 * Reference implementation of the Entity Form Dialog design system.
 * @see docs/UX_ENTITY_FORM_DIALOG_PATTERN.md
 */

import { CircleHelp, Loader2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { EquipmentParentPicker } from "@/components/assets/EquipmentParentPicker";
import {
  type EquipmentSearchOption,
  EquipmentSearchSelect,
} from "@/components/assets/EquipmentSearchSelect";
import { assetFormDisabledReasonKey } from "@/components/assets/asset-form-reason";
import { isRetiredStatus } from "@/components/assets/asset-tones";
import {
  EntityFormCollapsible,
  EntityFormDialog,
  EntityFormFieldGroup,
  EntityFormFooter,
  EntityFormHint,
  type EntityFormImageItem,
  EntityFormImageUploader,
  EntityFormSection,
  orderImagesForUpload,
  pickEntityFormImages,
  revealFirstFormError,
} from "@/components/entity-form";
import { PermitPreviewNote } from "@/components/permits/PermitPreviewNote";
import { usePermitPreview } from "@/components/permits/use-permit-preview";
import { ReferenceCombobox } from "@/components/reference/ReferenceCombobox";
import { FormField } from "@/components/ui/FormField";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { DecimalField } from "@/components/ui/decimal-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ListAccessNote } from "@/components/ui/list-access-note";
import { useUnsavedFormGuard } from "@/components/ui/unsaved-changes-guard";
import { useAppToast } from "@/hooks/use-toast";
import { appErrorReason } from "@/lib/app-error";
import { visibleOrgCode } from "@/lib/display";
import { useZodForm } from "@/lib/form-helpers";
import { useCanReadList } from "@/lib/list-access";
import { assetCreateSchema } from "@/schemas/asset-create.schema";
import { uploadAssetPhoto } from "@/services/asset-lifecycle-service";
import { getEquipmentTaxonomyCatalog } from "@/services/asset-service";
import { listOrgTree } from "@/services/org-node-service";
import { useAssetStore } from "@/stores/asset-store";
import { useEquipmentTaxonomy } from "@/stores/equipment-taxonomy-store";
import type { CreateAssetPayload, OrgTreeRow } from "@shared/ipc-types";

const FORM_ID = "asset-create-form";

function translateFieldError(
  message: string | undefined,
  translate: (key: string) => unknown,
): string | undefined {
  return message ? String(translate(message)) : undefined;
}

export function AssetCreateForm() {
  const { t } = useTranslation("equipment");
  const canReadOrg = useCanReadList("orgNodes");
  const { toast } = useAppToast();
  const open = useAssetStore((s) => s.showCreateForm);
  const closeForm = useAssetStore((s) => s.closeCreateForm);
  const submitCreate = useAssetStore((s) => s.createAsset);
  const saving = useAssetStore((s) => s.saving);
  const parentPreFill = useAssetStore((s) => s.parentPreFill);
  // A new asset is never created retired: retirement goes through Decommission.
  const { catalog: taxonomy } = useEquipmentTaxonomy();
  const retiredStatusCodes = useMemo(
    () =>
      (taxonomy?.statuses ?? [])
        .filter((s) => isRetiredStatus(taxonomy, s.code))
        .map((s) => s.code),
    [taxonomy],
  );

  const fieldError = (message: string | undefined) => translateFieldError(message, t);

  const [submitError, setSubmitError] = useState<string | null>(null);
  const [catalogReady, setCatalogReady] = useState(false);
  const [orgNodes, setOrgNodes] = useState<OrgTreeRow[]>([]);
  const [orgTreeError, setOrgTreeError] = useState<string | null>(null);
  const [referenceCatalogError, setReferenceCatalogError] = useState<string | null>(null);
  const [pendingPhotos, setPendingPhotos] = useState<EntityFormImageItem[]>([]);
  const [uploadingPhotos, setUploadingPhotos] = useState(false);
  // Purchase and warranty typed at creation (UX L2-28), saved with the asset (`commercial`).
  const [purchaseDate, setPurchaseDate] = useState("");
  const [warrantyEnd, setWarrantyEnd] = useState("");
  const [replacementValue, setReplacementValue] = useState<number | null>(null);
  const warrantyError =
    purchaseDate && warrantyEnd && warrantyEnd < purchaseDate
      ? t("commercial.errors.warrantyBeforePurchase")
      : undefined;

  const form = useZodForm(assetCreateSchema, {
    asset_code: "",
    asset_name: "",
    class_code: "",
    family_code: null,
    subfamily_code: null,
    criticality_code: "",
    status_code: "",
    manufacturer: null,
    model: null,
    serial_number: null,
    maintainable_boundary: true,
    org_node_id: 0 as unknown as number,
    parent_asset_id: parentPreFill?.id ?? null,
    commissioned_at: null,
    rams_schedule_reference_value_id: null,
    rams_utilization_factor: 1.0,
  });

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    reset,
    formState: { errors, isDirty },
  } = form;

  // What the user entered is cleared only when the form opens: a rights reload or a language
  // change re-reads the lists below but never discards typed values or chosen photos.
  useEffect(() => {
    if (!open) return;
    setSubmitError(null);
    setPendingPhotos([]);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setOrgTreeError(null);
    // Without the organisation view right the list is not requested; the field says why.
    if (!canReadOrg) return;
    void listOrgTree()
      .then(setOrgNodes)
      .catch((err) => {
        console.error("[AssetCreateForm] listOrgTree failed", err);
        setOrgTreeError(`${t("createForm.orgTreeLoadFailed")} ${appErrorReason(err)}`);
      });
  }, [open, t, canReadOrg]);

  useEffect(() => {
    if (!open) return;
    setReferenceCatalogError(null);
    setCatalogReady(false);
    void getEquipmentTaxonomyCatalog()
      .then(() => setCatalogReady(true))
      .catch((err) => {
        console.error("[AssetCreateForm] getEquipmentTaxonomyCatalog failed", err);
        setReferenceCatalogError(
          `${t("createForm.referenceCatalogLoadFailed")} ${appErrorReason(err)}`,
        );
        setCatalogReady(false);
      });
  }, [open, t]);

  useEffect(() => {
    if (open && parentPreFill) {
      setValue("parent_asset_id", parentPreFill.id);
    }
  }, [open, parentPreFill, setValue]);

  useEffect(() => {
    if (!open) return;
    reset({
      asset_code: "",
      asset_name: "",
      class_code: "",
      family_code: null,
      subfamily_code: null,
      criticality_code: "",
      status_code: "",
      manufacturer: null,
      model: null,
      serial_number: null,
      maintainable_boundary: true,
      org_node_id: 0 as unknown as number,
      parent_asset_id: parentPreFill?.id ?? null,
      commissioned_at: null,
      rams_schedule_reference_value_id: null,
      rams_utilization_factor: 1.0,
    });
    setPurchaseDate("");
    setWarrantyEnd("");
    setReplacementValue(null);
  }, [open, parentPreFill, reset]);

  const orgOptions: EquipmentSearchOption[] = useMemo(
    () =>
      orgNodes.map((n) => ({
        value: String(n.node.id),
        label: n.node.name,
        description: visibleOrgCode(n.node.code),
      })),
    [orgNodes],
  );

  const watchedClassCode = watch("class_code");
  const watchedCriticality = watch("criticality_code");
  // From the plant's permit rules, never from the criticality letter itself.
  const permitPreview = usePermitPreview(
    watchedCriticality?.trim()
      ? { class_code: watchedClassCode || null, criticality_code: watchedCriticality }
      : null,
  );
  const watchedFamilyCode = watch("family_code");
  const prevClassRef = useRef<string | null>(null);
  const prevFamilyRef = useRef<string | null>(null);

  useEffect(() => {
    const prev = prevClassRef.current;
    prevClassRef.current = watchedClassCode || null;
    if (prev != null && prev !== (watchedClassCode || null)) {
      setValue("family_code", null, { shouldValidate: true });
      setValue("subfamily_code", null, { shouldValidate: true });
    }
  }, [watchedClassCode, setValue]);

  useEffect(() => {
    const prev = prevFamilyRef.current;
    const next = watchedFamilyCode ?? null;
    prevFamilyRef.current = next;
    if (prev != null && prev !== next) {
      setValue("subfamily_code", null, { shouldValidate: true });
    }
  }, [watchedFamilyCode, setValue]);

  // Unsaved input: a field the user changed or a photo chosen (a parent passed in is not input).
  const { requestCancel, markSaved, guard } = useUnsavedFormGuard({
    dirty: isDirty || pendingPhotos.length > 0,
    onCancel: closeForm,
  });

  const onSubmit: Parameters<typeof handleSubmit>[0] = async (values) => {
    setSubmitError(null);
    if (
      !values.class_code?.trim() ||
      !values.criticality_code?.trim() ||
      !values.status_code?.trim()
    ) {
      setSubmitError(t("createForm.validation.referenceRequired"));
      revealFirstFormError(FORM_ID);
      return;
    }
    if (!values.org_node_id || values.org_node_id === 0) {
      setSubmitError(t("createForm.validation.orgRequired"));
      revealFirstFormError(FORM_ID);
      return;
    }
    if (warrantyError) {
      setSubmitError(warrantyError);
      revealFirstFormError(FORM_ID);
      return;
    }
    const hasCommercial = purchaseDate !== "" || warrantyEnd !== "" || replacementValue != null;

    const payload: CreateAssetPayload = {
      asset_code: values.asset_code.trim(),
      asset_name: values.asset_name.trim(),
      class_code: values.class_code.trim(),
      criticality_code: values.criticality_code.trim(),
      status_code: values.status_code.trim(),
      maintainable_boundary: values.maintainable_boundary ?? true,
      org_node_id: values.org_node_id,
      ...(values.family_code ? { family_code: values.family_code } : {}),
      ...(values.subfamily_code ? { subfamily_code: values.subfamily_code } : {}),
      ...(values.manufacturer ? { manufacturer: values.manufacturer } : {}),
      ...(values.model ? { model: values.model } : {}),
      ...(values.serial_number ? { serial_number: values.serial_number } : {}),
      ...(values.commissioned_at ? { commissioned_at: values.commissioned_at } : {}),
      ...(values.rams_schedule_reference_value_id != null
        ? { rams_schedule_reference_value_id: values.rams_schedule_reference_value_id }
        : {}),
      rams_utilization_factor: values.rams_utilization_factor ?? 1.0,
      ...(hasCommercial
        ? {
            commercial: {
              purchase_date: purchaseDate || null,
              warranty_expiry_date: warrantyEnd || null,
              replacement_value: replacementValue,
              cost_center_code: null,
              notes: null,
            },
          }
        : {}),
    };

    try {
      const asset = await submitCreate(
        payload,
        values.parent_asset_id != null ? { parentAssetId: values.parent_asset_id } : {},
      );

      const toUpload = orderImagesForUpload(pendingPhotos).filter((p) => Boolean(p.path));
      if (toUpload.length > 0) {
        setUploadingPhotos(true);
        let failed = 0;
        try {
          for (const photo of toUpload) {
            try {
              await uploadAssetPhoto({
                asset_id: asset.id,
                source_path: photo.path ?? "",
                caption: null,
              });
            } catch (err) {
              failed += 1;
              console.error("[AssetCreateForm] uploadAssetPhoto failed", err);
            }
          }
        } finally {
          setUploadingPhotos(false);
        }
        if (failed > 0) {
          toast({
            title: t("createForm.images.partialUploadFailed"),
            description: t("createForm.images.uploadFailedCount", {
              failed,
              total: toUpload.length,
            }),
            variant: "destructive",
          });
        }
      }

      markSaved();
      closeForm();
    } catch (err) {
      setSubmitError(appErrorReason(err));
      revealFirstFormError(FORM_ID);
    }
  };

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next && !saving && !uploadingPhotos) closeForm();
    },
    [closeForm, saving, uploadingPhotos],
  );

  const watchedOrgNode = watch("org_node_id");
  const busy = saving || uploadingPhotos;
  const disabledReasonKey = assetFormDisabledReasonKey({
    saving,
    photosBusy: uploadingPhotos,
    catalogReady,
    catalogFailed: referenceCatalogError != null,
  });

  return (
    <EntityFormDialog
      open={open}
      onOpenChange={handleOpenChange}
      title={t("createForm.title")}
      description={t("createForm.description")}
      footer={
        <EntityFormFooter
          formId={FORM_ID}
          cancelLabel={t("decommission.cancel")}
          primaryLabel={
            <>
              {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              {t("createForm.submit")}
            </>
          }
          onCancel={requestCancel}
          cancelDisabled={busy}
          primaryDisabled={!catalogReady}
          primaryDisabledReason={disabledReasonKey ? t(disabledReasonKey) : undefined}
          primaryLoading={busy}
        />
      }
    >
      {(orgTreeError || referenceCatalogError) && (
        <div className="space-y-2">
          {orgTreeError && <EntityFormHint>{orgTreeError}</EntityFormHint>}
          {referenceCatalogError && <EntityFormHint>{referenceCatalogError}</EntityFormHint>}
        </div>
      )}

      <form
        id={FORM_ID}
        onSubmit={(e) => void handleSubmit(onSubmit, () => revealFirstFormError(FORM_ID))(e)}
        className="space-y-6"
      >
        <EntityFormSection title={t("createForm.sections.identification")}>
          <FormField
            name="asset_code"
            label={t("form.identity.code.label")}
            error={fieldError(errors.asset_code?.message)}
            required
          >
            <Input
              id="asset_code"
              placeholder={t("form.identity.code.placeholder")}
              autoComplete="off"
              {...register("asset_code")}
            />
          </FormField>
          <FormField
            name="asset_name"
            label={t("form.identity.name.label")}
            error={fieldError(errors.asset_name?.message)}
            required
          >
            <Input
              id="asset_name"
              placeholder={t("form.identity.name.placeholder")}
              {...register("asset_name")}
            />
          </FormField>
        </EntityFormSection>

        <EntityFormSection title={t("createForm.sections.classification")}>
          <EntityFormFieldGroup>
            <FormField
              name="class_code"
              label={t("detail.fields.class")}
              error={fieldError(errors.class_code?.message)}
              required
            >
              <ReferenceCombobox
                id="class_code"
                referenceType="equipment.class"
                value={watch("class_code") || null}
                onChange={(v) =>
                  setValue("class_code", v ?? "", { shouldDirty: true, shouldValidate: true })
                }
                placeholder={t("createForm.selectClass")}
                allowClear={false}
                aria-invalid={!!errors.class_code}
              />
            </FormField>
            <FormField name="family_code" label={t("detail.fields.family")}>
              <ReferenceCombobox
                id="family_code"
                referenceType="equipment.family"
                value={watch("family_code") ?? null}
                onChange={(v) =>
                  setValue("family_code", v, { shouldDirty: true, shouldValidate: true })
                }
                parentCode={watchedClassCode || null}
                placeholder={t("createForm.selectFamilyOptional")}
                disabled={!watchedClassCode}
                allowClear
              />
            </FormField>
            <FormField name="subfamily_code" label={t("detail.fields.subfamily")}>
              <ReferenceCombobox
                id="subfamily_code"
                referenceType="equipment.subfamily"
                value={watch("subfamily_code") ?? null}
                onChange={(v) =>
                  setValue("subfamily_code", v, { shouldDirty: true, shouldValidate: true })
                }
                parentCode={watchedFamilyCode ?? null}
                placeholder={t("createForm.selectSubfamilyOptional")}
                disabled={!watchedFamilyCode}
                allowClear
              />
            </FormField>
          </EntityFormFieldGroup>
          <FormField
            name="criticality_code"
            label={t("detail.fields.criticality")}
            error={fieldError(errors.criticality_code?.message)}
            required
          >
            <ReferenceCombobox
              id="criticality_code"
              referenceType="equipment.criticality"
              value={watch("criticality_code") || null}
              onChange={(v) =>
                setValue("criticality_code", v ?? "", { shouldDirty: true, shouldValidate: true })
              }
              placeholder={t("createForm.selectCriticality")}
              allowClear={false}
              aria-invalid={!!errors.criticality_code}
            />
          </FormField>
          <PermitPreviewNote preview={permitPreview} subject="machine" />
        </EntityFormSection>

        <EntityFormSection title={t("createForm.sections.organization")}>
          <FormField
            name="org_node_id"
            label={t("detail.fields.site")}
            error={fieldError(errors.org_node_id?.message)}
            required
          >
            {canReadOrg ? (
              <EquipmentSearchSelect
                id="org_node_id"
                options={orgOptions}
                value={watchedOrgNode ? String(watchedOrgNode) : ""}
                onChange={(v) =>
                  setValue("org_node_id", Number(v), { shouldDirty: true, shouldValidate: true })
                }
                placeholder={t("createForm.selectOrg")}
                disabled={orgOptions.length === 0}
                aria-invalid={!!errors.org_node_id}
              />
            ) : (
              <ListAccessNote list="orgNodes" />
            )}
          </FormField>
          <FormField name="parent_asset_id" label={t("createForm.parentAsset")}>
            <EquipmentParentPicker
              id="parent_asset_id"
              value={watch("parent_asset_id") ?? null}
              onChange={(id) =>
                setValue("parent_asset_id", id, { shouldDirty: true, shouldValidate: true })
              }
              rootAssetId={parentPreFill?.id ?? null}
            />
          </FormField>
        </EntityFormSection>

        <EntityFormSection title={t("createForm.sections.technical")}>
          <FormField name="manufacturer" label={t("detail.fields.manufacturer")}>
            <Input id="manufacturer" {...register("manufacturer")} />
          </FormField>
          <FormField name="model" label={t("detail.fields.model")}>
            <Input id="model" {...register("model")} />
          </FormField>
          <FormField name="serial_number" label={t("detail.fields.serialNumber")}>
            <Input id="serial_number" {...register("serial_number")} />
          </FormField>
          <div className="flex items-center gap-2">
            <Checkbox
              id="maintainable_boundary"
              checked={watch("maintainable_boundary")}
              onCheckedChange={(c) =>
                setValue("maintainable_boundary", c === true, { shouldDirty: true })
              }
            />
            <Label htmlFor="maintainable_boundary" className="text-sm">
              {t("createForm.maintainableBoundary")}
            </Label>
          </div>
        </EntityFormSection>

        <EntityFormSection title={t("createForm.sections.lifecycle")}>
          <FormField
            name="status_code"
            label={t("detail.fields.status")}
            error={fieldError(errors.status_code?.message)}
            required
          >
            <ReferenceCombobox
              id="status_code"
              referenceType="equipment.status"
              value={watch("status_code") || null}
              onChange={(v) =>
                setValue("status_code", v ?? "", { shouldDirty: true, shouldValidate: true })
              }
              placeholder={t("createForm.selectStatus")}
              allowClear={false}
              excludeCodes={retiredStatusCodes}
              aria-invalid={!!errors.status_code}
            />
          </FormField>
          <FormField name="commissioned_at" label={t("detail.fields.commissioningDate")}>
            <DateField
              id="commissioned_at"
              value={watch("commissioned_at") ?? ""}
              onChange={(v) =>
                setValue("commissioned_at", v || null, { shouldDirty: true, shouldValidate: true })
              }
            />
          </FormField>
          <FormField name="purchase_date" label={t("commercial.purchaseDate")}>
            <DateField
              id="purchase_date"
              value={purchaseDate}
              onChange={(v) => setPurchaseDate(v)}
            />
          </FormField>
          <FormField
            name="warranty_expiry_date"
            label={t("commercial.warrantyExpiry")}
            error={warrantyError}
          >
            <DateField
              id="warranty_expiry_date"
              value={warrantyEnd}
              onChange={(v) => setWarrantyEnd(v)}
            />
          </FormField>
          <FormField
            name="replacement_value"
            label={t("commercial.replacementValue")}
            description={t("commercial.replacementValueHint")}
          >
            <DecimalField
              id="replacement_value"
              min={0}
              value={replacementValue}
              onValueChange={setReplacementValue}
            />
          </FormField>
        </EntityFormSection>

        <EntityFormSection title={t("createForm.sections.images")}>
          <EntityFormImageUploader
            items={pendingPhotos}
            onChange={setPendingPhotos}
            onPickFiles={pickEntityFormImages}
            disabled={busy}
            uploading={uploadingPhotos}
            emptyLabel={t("createForm.images.empty")}
            hintLabel={t("createForm.images.hint")}
            primaryLabel={t("createForm.images.primary")}
            removeLabel={t("createForm.images.remove")}
            addLabel={t("createForm.images.add")}
          />
        </EntityFormSection>

        <EntityFormCollapsible
          title={
            <span className="inline-flex items-center gap-1.5">
              {t("createForm.sections.rams")}
              <CircleHelp className="h-3.5 w-3.5 text-text-muted" aria-hidden />
            </span>
          }
          description={t("createForm.sections.ramsDescription")}
          defaultClosed
        >
          <FormField
            name="rams_schedule_reference_value_id"
            label={t("createForm.fields.ramsScheduleClass")}
          >
            <ReferenceCombobox
              id="rams_schedule_reference_value_id"
              referenceType="org.schedule_class"
              valueMode="id"
              value={
                watch("rams_schedule_reference_value_id") != null
                  ? String(watch("rams_schedule_reference_value_id"))
                  : null
              }
              onChange={(v) =>
                setValue(
                  "rams_schedule_reference_value_id",
                  v != null && v !== "" ? Number(v) : null,
                  { shouldDirty: true, shouldValidate: true },
                )
              }
              placeholder={t("createForm.selectScheduleClass")}
              allowClear
            />
          </FormField>
          <FormField
            name="rams_utilization_factor"
            label={t("rams.utilization")}
            error={fieldError(errors.rams_utilization_factor?.message)}
          >
            <DecimalField
              id="rams_utilization_factor"
              decimals={2}
              min={0.01}
              max={1.5}
              value={
                Number.isFinite(watch("rams_utilization_factor"))
                  ? (watch("rams_utilization_factor") ?? null)
                  : null
              }
              onValueChange={(v) =>
                setValue("rams_utilization_factor", v ?? Number.NaN, {
                  shouldDirty: true,
                  shouldValidate: true,
                })
              }
            />
            <p className="mt-1 text-[11px] text-text-muted">
              {t("createForm.fields.utilizationHint")}
            </p>
          </FormField>
        </EntityFormCollapsible>

        {submitError && (
          <div
            role="alert"
            className="rounded-tile border border-status-danger/30 bg-status-danger/10 px-3 py-2 text-sm text-status-danger"
          >
            {submitError}
          </div>
        )}
      </form>
      {guard}
    </EntityFormDialog>
  );
}
