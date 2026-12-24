import { Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { EntityFormImageUploader } from "@/components/entity-form/EntityFormImageUploader";
import type { EntityFormImageItem } from "@/components/entity-form/EntityFormImageUploader";
import { revealFirstFormError } from "@/components/entity-form/reveal-first-form-error";
import { ExternalCompanyDialog } from "@/components/personnel/ExternalCompaniesPanel";
import { PersonnelPickerCombobox } from "@/components/personnel/PersonnelCard";
import { PositionCombobox } from "@/components/personnel/PositionCombobox";
import { teamsForEntity } from "@/components/personnel/team-scope";
import { ReferenceCombobox } from "@/components/reference/ReferenceCombobox";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { DecimalField } from "@/components/ui/decimal-field";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ListAccessNote } from "@/components/ui/list-access-note";
import { Textarea } from "@/components/ui/textarea";
import { mfInput } from "@/design-system/tokens";
import { useFormatters } from "@/hooks/use-formatters";
import { useModuleCapabilities } from "@/hooks/use-module-capabilities";
import { usePermissions } from "@/hooks/use-permissions";
import { useAppToast } from "@/hooks/use-toast";
import { appErrorReason } from "@/lib/app-error";
import { formatOrgNodeLabel } from "@/lib/display";
import { usePermissionsLoading, useReadableLists } from "@/lib/list-access";
import { isModuleCapabilityAllowed } from "@/lib/module-capability";
import { cn } from "@/lib/utils";
import { getOrgDesignerSnapshot } from "@/services/org-designer-service";
import {
  createRateCard,
  getPositionRequirementSeed,
  listActiveTeams,
  listExternalCompanies,
  listPersonnel,
  uploadPersonnelPhoto,
} from "@/services/personnel-service";
import { listCertificationTypes } from "@/services/qualification-service";
import { usePersonnelStore } from "@/stores/personnel-store";
import type {
  CertificationType,
  OrgDesignerNodeRow,
  Personnel,
  PersonnelCertDraft,
  PersonnelCreateInput,
  PersonnelSkillDraft,
  PersonnelUpdateInput,
  TeamSummary,
} from "@shared/ipc-types";
import { P } from "@shared/rbac/permissions.generated";

import { PersonnelListSelect } from "./PersonnelListSelect";
import { clearableChanges } from "./personnel-update";
import { usePersonnelLists } from "./use-personnel-lists";

const EMPLOYMENT_ORIGINS = ["internal", "external"] as const;
/** Holds the form-level error, which a refused submit scrolls back into view. */
const FORM_ID = "personnel-create-form";

type SkillRow = {
  key: string;
  refValueIdStr: string | null;
  proficiency: number;
  sourceType: "position_seed" | "manual";
};
type CertRow = { key: string; certTypeId: number | null };

let rowKey = 0;
function nextKey() {
  return `r${++rowKey}`;
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <p className="mt-4 border-b pb-1 text-sm font-semibold text-text-secondary">{children}</p>;
}

export function PersonnelCreateDialog() {
  const { t } = useTranslation("personnel");
  const { t: tTraining } = useTranslation("training");
  const { currencyCode } = useFormatters();
  const { toast } = useAppToast();
  const { can } = usePermissions();
  const showCreateForm = usePersonnelStore((s) => s.showCreateForm);
  const editingPersonnel = usePersonnelStore((s) => s.editingPersonnel);
  const saving = usePersonnelStore((s) => s.saving);
  const storeError = usePersonnelStore((s) => s.error);
  const submitNewPersonnel = usePersonnelStore((s) => s.submitNewPersonnel);
  const updateExisting = usePersonnelStore((s) => s.updateExisting);
  const closeCreateForm = usePersonnelStore((s) => s.closeCreateForm);
  const isEdit = editingPersonnel != null;

  // ── Identity ──────────────────────────────────────────────────────────────
  const [fullName, setFullName] = useState("");
  const [employeeCode, setEmployeeCode] = useState("");
  // Employment type and status are values of the plant's lists (Données de référence).
  const lists = usePersonnelLists();
  const [employmentType, setEmploymentType] = useState<string>("");
  const [positionId, setPositionId] = useState<number | null>(null);

  // ── Origin & Contract ─────────────────────────────────────────────────────
  const [employmentOrigin, setEmploymentOrigin] = useState<string>("internal");
  const [externalCompanyId, setExternalCompanyId] = useState<number | null>(null);
  const [contractNumber, setContractNumber] = useState("");
  const [contractStart, setContractStart] = useState("");
  const [contractEnd, setContractEnd] = useState("");

  // ── Org Assignment ────────────────────────────────────────────────────────
  const [entityId, setEntityId] = useState<number | null>(null);
  const [teamId, setTeamId] = useState<number | null>(null);
  const [homeScheduleRefId, setHomeScheduleRefId] = useState<string | null>(null);
  const [supervisorId, setSupervisorId] = useState<number | null>(null);
  const [employmentStatus, setEmploymentStatus] = useState<string>("");
  const [hireDate, setHireDate] = useState("");

  // ── Photo ─────────────────────────────────────────────────────────────────
  const [photoItems, setPhotoItems] = useState<EntityFormImageItem[]>([]);

  // ── Skills ────────────────────────────────────────────────────────────────
  const [skills, setSkills] = useState<SkillRow[]>([]);

  // ── Certifications ────────────────────────────────────────────────────────
  const [certs, setCerts] = useState<CertRow[]>([]);

  // ── Contact ───────────────────────────────────────────────────────────────
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");

  // ── Labor rates (optional → creates personnel_rate_cards row) ─────────────
  const [laborRateInput, setLaborRateInput] = useState<number | null>(null);
  const [overtimeRateInput, setOvertimeRateInput] = useState<number | null>(null);

  // ── Access ────────────────────────────────────────────────────────────────
  const [createAccount, setCreateAccount] = useState(false);
  const [pendingPersonnelId, setPendingPersonnelId] = useState<number | null>(null);

  // ── Notes ─────────────────────────────────────────────────────────────────
  const [notes, setNotes] = useState("");

  // ── Lookups ───────────────────────────────────────────────────────────────
  const [entityNodes, setEntityNodes] = useState<OrgDesignerNodeRow[]>([]);
  const [crewOptions, setCrewOptions] = useState<TeamSummary[]>([]);
  const [crewsLoading, setCrewsLoading] = useState(false);
  const [companies, setCompanies] = useState<{ id: number; name: string }[]>([]);
  const [companyDialogOpen, setCompanyDialogOpen] = useState(false);
  const [personnelList, setPersonnelList] = useState<Personnel[]>([]);
  const [certTypes, setCertTypes] = useState<CertificationType[]>([]);
  const [localError, setLocalError] = useState<string | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);

  // CreateUserDialog state — opened after create if checkbox checked
  const [showCreateUser, setShowCreateUser] = useState(false);

  const isExternal = employmentOrigin === "external";
  const canCreateUsers = can(P.ADM_USERS);

  // Each picker list has its own read right (organisation, personnel, training): a list the user
  // may not read is not asked for and its picker says which right is missing. Each list loads
  // while the dialog is open once its right is known (still loading is not "not readable": the
  // list is asked as soon as the rights arrive). One list failing leaves only that picker empty.
  const permissionsLoading = usePermissionsLoading();
  const readable = useReadableLists([
    "orgNodes",
    "companies",
    "people",
    "teams",
    "certificationTypes",
  ]);
  // Certifications belong to the training module: when the plant's edition does not include it the
  // server refuses the list ("Permission refusée"), so it is neither asked for nor shown.
  const { capabilityMap, loading: capabilitiesLoading } = useModuleCapabilities();
  const trainingLicensed =
    !capabilitiesLoading && isModuleCapabilityAllowed(capabilityMap, P.TRN_VIEW);
  const readableRef = useRef(readable);
  readableRef.current = readable;

  useEffect(() => {
    if (!showCreateForm || !readable.orgNodes) return;
    let stale = false;
    getOrgDesignerSnapshot()
      .then((snap) => {
        if (stale) return;
        const nodes = snap.nodes.filter((n) => n.status === "active");
        const entityCandidates = nodes.filter((n) => n.active_binding_count > 0);
        setEntityNodes(
          entityCandidates.length > 0 ? entityCandidates : nodes.filter((n) => n.can_own_work),
        );
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [showCreateForm, readable.orgNodes]);

  useEffect(() => {
    if (!showCreateForm || !readable.companies) return;
    let stale = false;
    listExternalCompanies({})
      .then((ext) => {
        if (!stale) {
          setCompanies(
            ext.filter((c) => c.is_active !== 0).map((c) => ({ id: c.id, name: c.name })),
          );
        }
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [showCreateForm, readable.companies]);

  useEffect(() => {
    if (!showCreateForm || !readable.people) return;
    let stale = false;
    listPersonnel({ limit: 2000, offset: 0 })
      .then((personnel) => {
        if (!stale) setPersonnelList(personnel.items);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [showCreateForm, readable.people]);

  useEffect(() => {
    if (!showCreateForm || !readable.certificationTypes || !trainingLicensed) return;
    let stale = false;
    listCertificationTypes()
      .then((rows) => {
        if (!stale) setCertTypes(rows);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [showCreateForm, readable.certificationTypes, trainingLicensed]);

  // Teams usable from a unit: its own, those below it and those of the sites above it.
  const loadCrewsForEntity = useCallback(async (unitId: number) => {
    const [teams, snap] = await Promise.all([listActiveTeams({}), getOrgDesignerSnapshot()]);
    return teamsForEntity(teams, snap.nodes, unitId);
  }, []);

  const handleEntityChange = useCallback(
    async (nextEntityId: number | null) => {
      setEntityId(nextEntityId);
      if (nextEntityId == null || !readableRef.current.teams) {
        setTeamId(null);
        setCrewOptions([]);
        return;
      }
      setCrewsLoading(true);
      try {
        const crews = await loadCrewsForEntity(nextEntityId);
        setCrewOptions(crews);
        setTeamId((prev) => {
          if (prev == null) return null;
          return crews.some((c) => c.id === prev) ? prev : null;
        });
      } catch {
        setCrewOptions([]);
        setTeamId(null);
      } finally {
        setCrewsLoading(false);
      }
    },
    [loadCrewsForEntity],
  );

  const resetForm = useCallback(() => {
    setFullName("");
    setEmployeeCode("");
    setEmploymentType("");
    setPositionId(null);
    setEmploymentOrigin("internal");
    setExternalCompanyId(null);
    setContractNumber("");
    setContractStart("");
    setContractEnd("");
    setEntityId(null);
    setTeamId(null);
    setHomeScheduleRefId(null);
    setSupervisorId(null);
    setEmploymentStatus("");
    setHireDate("");
    setPhotoItems([]);
    setSkills([]);
    setCerts([]);
    setEmail("");
    setPhone("");
    setLaborRateInput(null);
    setOvertimeRateInput(null);
    setCreateAccount(false);
    setNotes("");
    setLocalError(null);
  }, []);

  // The form is reset and prefilled once per opening, when the rights are known (the team list of
  // the edited person needs them); a later reload of the rights does not wipe what was typed.
  const preparedForOpen = useRef(false);
  useEffect(() => {
    if (!showCreateForm) {
      preparedForOpen.current = false;
      return;
    }
    if (permissionsLoading || preparedForOpen.current) return;
    preparedForOpen.current = true;
    resetForm();
    void (async () => {
      const editing = usePersonnelStore.getState().editingPersonnel;
      if (!editing) return;
      setFullName(editing.full_name);
      setEmployeeCode(editing.employee_code);
      setEmploymentType(editing.employment_type);
      setPositionId(editing.position_id);
      setEmploymentOrigin(editing.employment_origin || "internal");
      setExternalCompanyId(editing.external_company_id);
      setContractNumber(editing.contract_number ?? "");
      setContractStart(editing.contract_start_date ?? "");
      setContractEnd(editing.contract_end_date ?? "");
      setHomeScheduleRefId(
        editing.home_schedule_reference_value_id != null
          ? String(editing.home_schedule_reference_value_id)
          : null,
      );
      setSupervisorId(editing.supervisor_id);
      setEmploymentStatus(editing.employment_status);
      setHireDate(editing.hire_date ?? "");
      setEmail(editing.email ?? "");
      setPhone(editing.phone ?? "");
      setNotes(editing.notes ?? "");
      setEntityId(editing.primary_entity_id);
      if (editing.primary_entity_id == null || !readableRef.current.teams) {
        setCrewOptions([]);
        setTeamId(null);
        return;
      }
      setCrewsLoading(true);
      try {
        const crews = await loadCrewsForEntity(editing.primary_entity_id);
        setCrewOptions(crews);
        setTeamId(
          editing.primary_team_id != null && crews.some((c) => c.id === editing.primary_team_id)
            ? editing.primary_team_id
            : null,
        );
      } catch {
        setCrewOptions([]);
        setTeamId(null);
      } finally {
        setCrewsLoading(false);
      }
    })();
  }, [showCreateForm, permissionsLoading, resetForm, loadCrewsForEntity]);

  // Seed skills/certs when position changes
  const handlePositionChange = useCallback(
    async (id: number | null) => {
      setPositionId(id);
      // Manually added skills stay; only the rows seeded by the previous position are replaced.
      const keepManual = (rows: SkillRow[]) => rows.filter((r) => r.sourceType !== "position_seed");
      if (!id) {
        setSkills(keepManual);
        return;
      }
      try {
        const seed = await getPositionRequirementSeed(id);
        setSkills((prev) => {
          const manual = keepManual(prev);
          const manualRefs = new Set(manual.map((r) => r.refValueIdStr));
          return [
            ...manual,
            ...seed.skill_reference_value_ids
              .filter((refId) => !manualRefs.has(String(refId)))
              .map((refId) => ({
                key: nextKey(),
                refValueIdStr: String(refId),
                proficiency: 1,
                sourceType: "position_seed" as const,
              })),
          ];
        });
        // Certifications belong to the training module: not seeded (nor sent) when it is not licensed.
        if (trainingLicensed)
          setCerts((prev) => {
            const have = new Set(prev.map((c) => c.certTypeId));
            return [
              ...prev,
              ...seed.certification_type_ids
                .filter((certId) => !have.has(certId))
                .map((certId) => ({ key: nextKey(), certTypeId: certId })),
            ];
          });
      } catch (err) {
        // Said, not swallowed: the form still works, the requirements are added by hand.
        setLocalError(t("create.positionSeedFailed", { msg: appErrorReason(err) }));
      }
    },
    [t, trainingLicensed],
  );

  // ── Photo picker ──────────────────────────────────────────────────────────
  const pickSinglePhoto = useCallback(async (): Promise<EntityFormImageItem[]> => {
    if (photoItems.length >= 1) return [];
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        multiple: false,
        filters: [{ name: "Photo", extensions: ["png", "jpg", "jpeg", "webp"] }],
      });
      if (!selected) return [];
      const path = typeof selected === "string" ? selected : (selected as { path?: string }).path;
      if (!path) return [];
      const name = path.replace(/\\/g, "/").split("/").pop() ?? "photo";
      return [{ id: `photo-${Date.now()}`, name, path, isPrimary: true }];
    } catch {
      return [];
    }
  }, [photoItems]);

  const handlePhotoChange = (items: EntityFormImageItem[]) => {
    setPhotoItems(items.slice(0, 1));
  };

  // ── Skills editor ─────────────────────────────────────────────────────────
  const addSkill = () =>
    setSkills((p) => [
      ...p,
      { key: nextKey(), refValueIdStr: null, proficiency: 1, sourceType: "manual" },
    ]);
  const removeSkill = (key: string) => setSkills((p) => p.filter((s) => s.key !== key));
  const updateSkillRef = (key: string, val: string | null) =>
    setSkills((p) =>
      p.map((s) =>
        s.key === key ? { ...s, refValueIdStr: val, sourceType: "manual" as const } : s,
      ),
    );
  const updateSkillProf = (key: string, val: string) =>
    setSkills((p) =>
      p.map((s) =>
        s.key === key ? { ...s, proficiency: Math.max(1, Math.min(5, Number(val))) } : s,
      ),
    );

  // ── Certs editor ──────────────────────────────────────────────────────────
  const addCert = () => setCerts((p) => [...p, { key: nextKey(), certTypeId: null }]);
  const removeCert = (key: string) => setCerts((p) => p.filter((c) => c.key !== key));
  const updateCertType = (key: string, val: string) =>
    setCerts((p) =>
      p.map((c) => (c.key === key ? { ...c, certTypeId: val ? Number(val) : null } : c)),
    );

  // ── Submit ────────────────────────────────────────────────────────────────
  const handleSubmit = async () => {
    setLocalError(null);
    const name = fullName.trim();
    const code = employeeCode.trim();

    const errors: string[] = [];
    if (!name) errors.push(t("validation.nameRequired"));
    if (!code) errors.push(t("validation.codeRequired", "Employee code is required"));
    if (!positionId) errors.push(t("validation.positionRequired", "Position is required"));
    if (!entityId) errors.push(t("validation.entityRequired", "Entity is required"));
    if (!employmentType) errors.push(t("validation.employmentTypeRequired"));
    if (!employmentStatus) errors.push(t("validation.employmentStatusRequired"));
    if (!teamId) errors.push(t("validation.teamRequired", "Crew is required"));
    if (entityId && teamId && !crewsLoading && crewOptions.length === 0) {
      errors.push(t("validation.noCrewsForEntity"));
    }
    if (entityId && teamId && crewOptions.length > 0 && !crewOptions.some((c) => c.id === teamId)) {
      errors.push(t("validation.teamOutOfScope"));
    }
    if (!homeScheduleRefId) errors.push(t("validation.scheduleRequired", "Schedule is required"));
    if (isExternal && !externalCompanyId)
      errors.push(t("validation.companyRequired", "External company is required"));

    if (overtimeRateInput !== null && laborRateInput === null) {
      errors.push(t("validation.laborRateRequiredForOvertime"));
    }
    const parsedLabor: number | null = laborRateInput;
    const parsedOvertime = laborRateInput !== null ? (overtimeRateInput ?? 0) : 0;

    if (errors.length > 0) {
      setLocalError(errors.join(" · "));
      revealFirstFormError(FORM_ID);
      return;
    }

    // Narrow required IDs for TypeScript after the validation gate above.
    if (positionId === null || entityId === null || teamId === null || !homeScheduleRefId) {
      return;
    }

    const skillDrafts: PersonnelSkillDraft[] = skills
      .filter((s) => s.refValueIdStr)
      .map((s) => ({
        reference_value_id: Number(s.refValueIdStr),
        proficiency_level: s.proficiency,
        source_type: s.sourceType,
      }));

    const certDrafts: PersonnelCertDraft[] = (trainingLicensed ? certs : [])
      .filter((c): c is typeof c & { certTypeId: number } => c.certTypeId !== null)
      .map((c) => ({ certification_type_id: c.certTypeId }));

    const input: PersonnelCreateInput = {
      full_name: name,
      employee_code: code,
      employment_type: employmentType,
      employment_origin: employmentOrigin,
      employment_status: employmentStatus,
      position_id: positionId,
      primary_entity_id: entityId,
      primary_team_id: teamId,
      home_schedule_reference_value_id: Number(homeScheduleRefId),
      supervisor_id: supervisorId ?? null,
      hire_date: hireDate || null,
      email: email.trim() || null,
      phone: phone.trim() || null,
      external_company_id: isExternal ? (externalCompanyId ?? null) : null,
      contract_number: isExternal && contractNumber.trim() ? contractNumber.trim() : null,
      contract_start_date: isExternal && contractStart ? contractStart : null,
      contract_end_date: isExternal && contractEnd ? contractEnd : null,
      notes: notes.trim() || null,
      ...(skillDrafts.length > 0 ? { skills: skillDrafts } : {}),
      ...(certDrafts.length > 0 ? { certifications: certDrafts } : {}),
    };

    const persistRateCard = async (personnelId: number) => {
      if (parsedLabor == null) return;
      await createRateCard(personnelId, parsedLabor, parsedOvertime, null, "manual");
    };

    try {
      if (isEdit && editingPersonnel) {
        const update: PersonnelUpdateInput = {
          id: editingPersonnel.id,
          expected_row_version: editingPersonnel.row_version,
          full_name: name,
          employment_type: employmentType,
          employment_origin: employmentOrigin,
          employment_status: employmentStatus,
          position_id: positionId,
          primary_entity_id: entityId,
          primary_team_id: teamId,
          home_schedule_reference_value_id: Number(homeScheduleRefId),
          // Optional fields: sent only when changed — an emptied field is sent as null (cleared),
          // an untouched one is left out (unchanged).
          ...clearableChanges(editingPersonnel, {
            supervisor_id: supervisorId ?? null,
            hire_date: hireDate || null,
            email: email.trim() || null,
            phone: phone.trim() || null,
            external_company_id: isExternal ? (externalCompanyId ?? null) : null,
            contract_number: isExternal && contractNumber.trim() ? contractNumber.trim() : null,
            contract_start_date: isExternal && contractStart ? contractStart : null,
            contract_end_date: isExternal && contractEnd ? contractEnd : null,
            notes: notes.trim() || null,
          }),
        };
        await updateExisting(update);
        try {
          await persistRateCard(editingPersonnel.id);
        } catch (rateErr) {
          setLocalError(t("create.rateCardFailed", { msg: appErrorReason(rateErr) }));
          revealFirstFormError(FORM_ID);
          return;
        }
        // A photo chosen while editing replaces the current one (the edit form starts empty).
        const editPhoto = photoItems[0];
        if (editPhoto?.path) {
          setPhotoUploading(true);
          try {
            await uploadPersonnelPhoto(editingPersonnel.id, editPhoto.path);
          } catch (photoErr) {
            setLocalError(t("create.photoUploadWarning", { msg: appErrorReason(photoErr) }));
            revealFirstFormError(FORM_ID);
            return;
          } finally {
            setPhotoUploading(false);
          }
        }
        toast({ title: t("create.savedEdit", { name }), variant: "success" });
        closeCreateForm();
        return;
      }

      const created = await submitNewPersonnel(input);

      try {
        await persistRateCard(created.id);
      } catch (rateErr) {
        await usePersonnelStore.getState().openPersonnel(created.id);
        usePersonnelStore.setState({
          error: t("create.rateCardFailed", { msg: appErrorReason(rateErr) }),
        });
        return;
      }

      // Upload photo if staged
      const stagedPhoto = photoItems[0];
      if (stagedPhoto?.path) {
        setPhotoUploading(true);
        try {
          await uploadPersonnelPhoto(created.id, stagedPhoto.path);
        } catch (photoErr) {
          // Non-fatal — show warning but don't block
          setLocalError(t("create.photoUploadWarning", { msg: appErrorReason(photoErr) }));
        } finally {
          setPhotoUploading(false);
        }
      }

      toast({ title: t("create.created", { name }), variant: "success" });

      // Open CreateUserDialog if requested
      if (createAccount && canCreateUsers) {
        setPendingPersonnelId(created.id);
        setShowCreateUser(true);
      }
    } catch {
      // The store holds the error shown at the top of the form.
      revealFirstFormError(FORM_ID);
    }
  };

  // Lazy-load CreateUserDialog to avoid circular bundle concerns
  const [CreateUserDialog, setCreateUserDialogComponent] = useState<React.ComponentType<{
    open: boolean;
    onClose: () => void;
    onCreated: () => void;
    initialPersonnelId?: number | null;
    lockPersonnel?: boolean;
  }> | null>(null);

  useEffect(() => {
    if (showCreateUser && !CreateUserDialog) {
      void import("@/components/admin/CreateUserDialog").then((mod) => {
        setCreateUserDialogComponent(() => mod.CreateUserDialog);
      });
    }
  }, [showCreateUser, CreateUserDialog]);

  return (
    <>
      <Dialog open={showCreateForm} onOpenChange={(open) => !open && closeCreateForm()}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{isEdit ? t("create.editTitle") : t("create.title")}</DialogTitle>
          </DialogHeader>

          <div id={FORM_ID} className="space-y-3 py-2">
            {localError || storeError ? (
              <p
                role="alert"
                className="rounded-tile border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive"
              >
                {localError ?? storeError}
              </p>
            ) : null}

            {/* ── Identity ───────────────────────────────────────────── */}
            <SectionLabel>{t("create.section.identity", "Identity")}</SectionLabel>

            <div className="field-row grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="per-full-name">{t("field.fullName")} *</Label>
                <Input
                  id="per-full-name"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  autoComplete="name"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="per-emp-code">{t("field.employeeCode")} *</Label>
                <Input
                  id="per-emp-code"
                  value={employeeCode}
                  onChange={(e) => setEmployeeCode(e.target.value)}
                  placeholder="EMP-001"
                  autoComplete="off"
                  disabled={isEdit}
                />
              </div>
            </div>

            <div className="field-row grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t("field.employmentType")} *</Label>
                <PersonnelListSelect
                  list="employment_types"
                  lists={lists}
                  value={employmentType}
                  onChange={setEmploymentType}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t("field.position")} *</Label>
                <PositionCombobox
                  value={positionId}
                  onChange={(id) => void handlePositionChange(id)}
                />
              </div>
            </div>

            {/* ── Origin & Contract ───────────────────────────────────── */}
            <SectionLabel>{t("create.section.origin", "Origin & Contract")}</SectionLabel>

            <div className="space-y-1.5">
              <Label>{t("field.employmentOrigin", "Employment origin")} *</Label>
              <div className="flex gap-4">
                {EMPLOYMENT_ORIGINS.map((origin) => (
                  <label key={origin} className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="employment-origin"
                      value={origin}
                      checked={employmentOrigin === origin}
                      onChange={() => setEmploymentOrigin(origin)}
                      className="h-4 w-4"
                    />
                    {t(`employmentOrigin.${origin}`)}
                  </label>
                ))}
              </div>
            </div>

            {isExternal ? (
              <div className="space-y-3 rounded-tile border border-tone-attention-border bg-tone-attention-bg p-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="per-company">{t("field.company")} *</Label>
                    {can(P.PER_MANAGE) ? (
                      <Button
                        type="button"
                        size="compact"
                        variant="ghost"
                        className="gap-1 px-2"
                        onClick={() => setCompanyDialogOpen(true)}
                      >
                        <Plus aria-hidden />
                        {t("companies.add")}
                      </Button>
                    ) : null}
                  </div>
                  <select
                    id="per-company"
                    className={mfInput.nativeSelect}
                    value={externalCompanyId ?? ""}
                    onChange={(e) =>
                      setExternalCompanyId(e.target.value ? Number(e.target.value) : null)
                    }
                  >
                    <option value="">—</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  {!readable.companies ? <ListAccessNote list="companies" /> : null}
                </div>
                <div className="field-row grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="per-contract-no">
                      {t("field.contractNumber", "Contract No.")}
                    </Label>
                    <Input
                      id="per-contract-no"
                      value={contractNumber}
                      onChange={(e) => setContractNumber(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="per-contract-start">
                      {t("field.contractStart", "Contract start")}
                    </Label>
                    <DateField
                      id="per-contract-start"
                      value={contractStart}
                      onChange={(v) => setContractStart(v)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="per-contract-end">
                      {t("field.contractEnd", "Contract end")}
                    </Label>
                    <DateField
                      id="per-contract-end"
                      value={contractEnd}
                      onChange={(v) => setContractEnd(v)}
                    />
                  </div>
                </div>
              </div>
            ) : null}

            {/* ── Organizational Assignment ───────────────────────────── */}
            <SectionLabel>
              {t("create.section.assignment", "Organizational Assignment")}
            </SectionLabel>

            <div className="field-row grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t("field.entity")} *</Label>
                <select
                  className={mfInput.nativeSelect}
                  value={entityId ?? ""}
                  onChange={(e) =>
                    void handleEntityChange(e.target.value ? Number(e.target.value) : null)
                  }
                >
                  <option value="">—</option>
                  {entityNodes.map((n) => (
                    <option key={n.node_id} value={n.node_id}>
                      {formatOrgNodeLabel(n.code, n.name)}
                    </option>
                  ))}
                </select>
                {!readable.orgNodes ? <ListAccessNote list="orgNodes" /> : null}
              </div>
              <div className="space-y-1.5">
                <Label>{t("field.team")} *</Label>
                <select
                  className={mfInput.nativeSelect}
                  value={teamId ?? ""}
                  disabled={entityId == null || crewsLoading}
                  onChange={(e) => setTeamId(e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">—</option>
                  {crewOptions.map((crew) => (
                    <option key={crew.id} value={crew.id}>
                      {crew.code} — {crew.name}
                    </option>
                  ))}
                </select>
                {!readable.teams ? <ListAccessNote list="teams" /> : null}
                {readable.teams && entityId != null && !crewsLoading && crewOptions.length === 0 ? (
                  <p className="text-xs text-destructive">{t("validation.noCrewsForEntity")}</p>
                ) : null}
              </div>
            </div>

            <div className="field-row grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t("field.schedule")} *</Label>
                <ReferenceCombobox
                  id="per-home-schedule"
                  referenceType="org.schedule_class"
                  valueMode="id"
                  value={homeScheduleRefId}
                  onChange={setHomeScheduleRefId}
                  placeholder={t("field.schedule")}
                />
              </div>
              <div className="space-y-1.5">
                <Label>{t("field.supervisor")}</Label>
                <PersonnelPickerCombobox
                  items={personnelList}
                  value={supervisorId}
                  onChange={setSupervisorId}
                  placeholder={t("create.supervisor.placeholder")}
                />
                {!readable.people ? <ListAccessNote list="people" /> : null}
              </div>
            </div>

            <div className="field-row grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>{t("field.employmentStatus", "Employment status")} *</Label>
                <PersonnelListSelect
                  list="employment_statuses"
                  lists={lists}
                  value={employmentStatus}
                  onChange={setEmploymentStatus}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="per-hire-date">{t("field.hireDate")}</Label>
                <DateField id="per-hire-date" value={hireDate} onChange={(v) => setHireDate(v)} />
              </div>
            </div>

            {/* ── Photo ───────────────────────────────────────────────── */}
            <SectionLabel>{t("create.section.photo", "Photo")}</SectionLabel>
            <EntityFormImageUploader
              items={photoItems}
              onChange={handlePhotoChange}
              onPickFiles={pickSinglePhoto}
              uploading={photoUploading}
              maxItems={1}
              emptyLabel={isEdit ? t("create.photo.editKeepsCurrent") : t("create.photo.empty")}
              hintLabel={t("create.photo.hint", "Click to select a profile photo (PNG, JPG, WEBP)")}
              addLabel={t("create.photo.add")}
              primaryLabel={t("create.photo.primary")}
              removeLabel={t("create.photo.remove")}
            />

            {isEdit ? (
              // The update command carries no skills or certifications: editing them here would
              // be silently dropped. They are maintained in the person's Qualifications tab.
              <>
                <SectionLabel>{t("create.section.skills", "Skills")}</SectionLabel>
                <p className="rounded-tile border border-tone-info-border bg-tone-info-bg px-3 py-2 text-xs text-tone-info-fg">
                  {t("create.qualificationsInRecord")}
                </p>
              </>
            ) : (
              <>
                {/* ── Skills ──────────────────────────────────────────────── */}
                <div className="flex items-center justify-between">
                  <SectionLabel>{t("create.section.skills", "Skills")}</SectionLabel>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-4 gap-1 text-xs"
                    onClick={addSkill}
                  >
                    <Plus />
                    {t("create.skill.add", "Add skill")}
                  </Button>
                </div>
                {skills.length === 0 ? (
                  <p className="text-xs text-text-muted">{t("create.skill.empty")}</p>
                ) : (
                  <div className="space-y-2">
                    {skills.map((skill) => (
                      <div key={skill.key} className="flex items-center gap-2">
                        <div className="flex-1">
                          <ReferenceCombobox
                            referenceType="personnel.skills"
                            valueMode="id"
                            value={skill.refValueIdStr}
                            onChange={(val) => updateSkillRef(skill.key, val)}
                            placeholder={t("create.skill.placeholder")}
                          />
                        </div>
                        <select
                          className={cn(mfInput.nativeSelect, "w-48")}
                          value={skill.proficiency}
                          onChange={(e) => updateSkillProf(skill.key, e.target.value)}
                          aria-label={t("create.skill.proficiency", "Proficiency")}
                        >
                          {[1, 2, 3, 4, 5].map((lvl) => (
                            <option key={lvl} value={lvl}>
                              {tTraining(`level.${lvl}`)}
                            </option>
                          ))}
                        </select>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="shrink-0 text-destructive hover:text-destructive"
                          onClick={() => removeSkill(skill.key)}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}

                {/* ── Certifications (training module) ─────────────────────── */}
                {trainingLicensed ? (
                  <>
                    <div className="flex items-center justify-between">
                      <SectionLabel>{t("create.section.certs", "Certifications")}</SectionLabel>
                      {readable.certificationTypes ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="mt-4 gap-1 text-xs"
                          onClick={addCert}
                        >
                          <Plus />
                          {t("create.cert.add", "Add certification")}
                        </Button>
                      ) : null}
                    </div>
                    {!readable.certificationTypes ? (
                      <ListAccessNote list="certificationTypes" />
                    ) : certs.length === 0 ? (
                      <p className="text-xs text-text-muted">{t("create.cert.empty")}</p>
                    ) : (
                      <div className="space-y-2">
                        {certs.map((cert) => (
                          <div key={cert.key} className="flex items-center gap-2">
                            <select
                              className={cn(mfInput.nativeSelect, "w-auto flex-1")}
                              value={cert.certTypeId ?? ""}
                              onChange={(e) => updateCertType(cert.key, e.target.value)}
                            >
                              <option value="">{t("create.cert.placeholder")}</option>
                              {certTypes.map((ct) => (
                                <option key={ct.id} value={ct.id}>
                                  {ct.code} — {ct.name}
                                </option>
                              ))}
                            </select>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="shrink-0 text-destructive hover:text-destructive"
                              onClick={() => removeCert(cert.key)}
                            >
                              <Trash2 />
                            </Button>
                          </div>
                        ))}
                      </div>
                    )}
                  </>
                ) : null}
              </>
            )}

            {/* ── Contact ─────────────────────────────────────────────── */}
            <SectionLabel>{t("create.section.contact", "Contact")}</SectionLabel>
            <div className="field-row grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="per-email">{t("field.email")}</Label>
                <Input
                  id="per-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="email"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="per-phone">{t("field.phone")}</Label>
                <Input
                  id="per-phone"
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  autoComplete="tel"
                />
              </div>
            </div>

            {/* ── Labor rates ─────────────────────────────────────────── */}
            <SectionLabel>{t("create.section.rates")}</SectionLabel>
            <p className="text-[11px] text-text-muted">{t("create.ratesHint")}</p>
            <div className="field-row grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="per-labor-rate">
                  {t("field.laborRate")} ({currencyCode}/h)
                </Label>
                <DecimalField
                  id="per-labor-rate"
                  fixed
                  value={laborRateInput}
                  onValueChange={setLaborRateInput}
                  placeholder={t("field.laborRatePlaceholder")}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="per-overtime-rate">
                  {t("field.overtimeRate")} ({currencyCode}/h)
                </Label>
                <DecimalField
                  id="per-overtime-rate"
                  fixed
                  value={overtimeRateInput}
                  onValueChange={setOvertimeRateInput}
                  placeholder={t("field.overtimeRatePlaceholder")}
                />
              </div>
            </div>

            {/* ── MaintaFox Account ────────────────────────────────────── */}
            {canCreateUsers ? (
              <>
                <SectionLabel>{t("create.section.access", "Platform Access")}</SectionLabel>
                <div className="flex items-start gap-2.5">
                  <Checkbox
                    id="per-create-account"
                    checked={createAccount}
                    onCheckedChange={(checked) => setCreateAccount(checked === true)}
                    className="mt-0.5"
                  />
                  <div>
                    <label
                      htmlFor="per-create-account"
                      className="cursor-pointer text-sm font-medium"
                    >
                      {t("create.account.label")}
                    </label>
                    <p className="mt-0.5 text-xs text-text-secondary">{t("create.account.hint")}</p>
                  </div>
                </div>
              </>
            ) : null}

            {/* ── Notes ───────────────────────────────────────────────── */}
            <SectionLabel>{t("create.section.notes", "Notes")}</SectionLabel>
            <Textarea
              id="per-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder={t("create.notes.placeholder")}
            />
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={closeCreateForm} disabled={saving}>
              {t("create.cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={saving || photoUploading}
            >
              {saving ? t("common.loading") : isEdit ? t("create.save") : t("create.submit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ExternalCompanyDialog
        open={companyDialogOpen}
        company={null}
        onOpenChange={setCompanyDialogOpen}
        onSaved={(company) => {
          setCompanies((prev) =>
            [...prev, { id: company.id, name: company.name }].sort((a, b) =>
              a.name.localeCompare(b.name),
            ),
          );
          setExternalCompanyId(company.id);
        }}
      />

      {/* CreateUserDialog — opened after personnel is created if checkbox was checked */}
      {CreateUserDialog && showCreateUser ? (
        <CreateUserDialog
          open={showCreateUser}
          onClose={() => {
            setShowCreateUser(false);
            setPendingPersonnelId(null);
          }}
          onCreated={() => {
            setShowCreateUser(false);
            setPendingPersonnelId(null);
          }}
          initialPersonnelId={pendingPersonnelId}
          lockPersonnel
        />
      ) : null}
    </>
  );
}
