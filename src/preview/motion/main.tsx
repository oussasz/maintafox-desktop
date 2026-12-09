// DESIGN PREVIEW ONLY (motion-preview.html, `vite`; never built into the app): the real shared
// components that carry the motion system — loader, Button, Tabs, DropdownMenu, Select, Dialog —
// on one page, to look at them in a browser. Add `#dark` to the address for the dark theme.
import { Download, MoreHorizontal, Play, Settings } from "lucide-react";
import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { BusyPanel, LoadingScreen, MaintafoxLoader } from "@/components/ui/maintafox-loader";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useSuccessFlash } from "@/hooks/use-success-flash";
import "@/styles/globals.css";

function setTheme(dark: boolean) {
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(dark ? "dark" : "light");
}
setTheme(location.hash === "#dark");

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-f13 rounded-card border border-surface-border bg-surface-1 p-f21">
      <h2 className="text-sm font-semibold text-text-secondary">{title}</h2>
      {children}
    </section>
  );
}

function CalculerDemo() {
  const [busy, setBusy] = useState(false);
  const [ok, flash] = useSuccessFlash();
  return (
    <Button
      id="demo-calc"
      loading={busy}
      success={ok}
      onClick={() => {
        setBusy(true);
        setTimeout(() => {
          setBusy(false);
          flash();
        }, 1500);
      }}
    >
      <Play aria-hidden />
      Calculer
    </Button>
  );
}

function Boot() {
  const [boot, setBoot] = useState(location.hash === "#boot");
  useEffect(() => {
    if (!boot) return;
    const timer = setTimeout(() => setBoot(false), 4200);
    return () => clearTimeout(timer);
  }, [boot]);
  if (boot) return <LoadingScreen message="Démarrage de Maintafox…" />;
  return <Page />;
}

function Page() {
  const [tab, setTab] = useState("apercu");
  return (
    <div className="min-h-screen bg-frame p-f21">
      <div className="mx-auto grid max-w-4xl gap-f21 rounded-frame bg-surface-0 p-f34">
        <div className="flex items-center justify-between">
          <h1 className="text-title font-semibold text-text-primary">Aperçu du mouvement</h1>
          <Button
            id="theme-toggle"
            variant="outline"
            onClick={() => setTheme(!document.documentElement.classList.contains("dark"))}
          >
            Clair / sombre
          </Button>
        </div>

        <Section title="Chargeur">
          <div className="flex flex-wrap items-center gap-f34">
            <MaintafoxLoader size={89} />
            <MaintafoxLoader size={55} />
            <MaintafoxLoader size={34} />
            <BusyPanel message="Calcul en cours…" className="w-80" />
          </div>
        </Section>

        <Section title="Boutons">
          <div className="flex flex-wrap items-center gap-f13">
            <Button id="btn-primary">Enregistrer</Button>
            <Button variant="secondary">Secondaire</Button>
            <Button variant="outline">
              <Download aria-hidden />
              Exporter
            </Button>
            <Button variant="ghost">Annuler</Button>
            <Button variant="destructive">Supprimer</Button>
            <Button size="icon" variant="outline" aria-label="Réglages">
              <Settings />
            </Button>
            <CalculerDemo />
          </div>
        </Section>

        <Section title="Onglets, menu, liste, boîte de dialogue">
          <div className="flex flex-wrap items-center gap-f21">
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList id="demo-tabs">
                <TabsTrigger value="apercu">Aperçu</TabsTrigger>
                <TabsTrigger value="historique">Historique</TabsTrigger>
                <TabsTrigger value="documents">Documents</TabsTrigger>
                <TabsTrigger value="plus">Plus</TabsTrigger>
              </TabsList>
            </Tabs>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button id="demo-menu" variant="outline">
                  <MoreHorizontal aria-hidden />
                  Actions
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem>Dupliquer</DropdownMenuItem>
                <DropdownMenuItem>Exporter en CSV</DropdownMenuItem>
                <DropdownMenuItem>Imprimer</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem>Archiver</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <Select defaultValue="a">
              <SelectTrigger id="demo-select" className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="a">Pompe centrifuge</SelectItem>
                <SelectItem value="b">Compresseur d’air</SelectItem>
                <SelectItem value="c">Convoyeur à bande</SelectItem>
                <SelectItem value="d">Four de séchage</SelectItem>
              </SelectContent>
            </Select>

            <Dialog>
              <DialogTrigger asChild>
                <Button id="demo-dialog">Ouvrir la fenêtre</Button>
              </DialogTrigger>
              <DialogContent confirmDiscard={false}>
                <DialogHeader>
                  <DialogTitle>Nouvelle intervention</DialogTitle>
                  <DialogDescription>
                    La fenêtre grandit depuis le bouton qui l’a ouverte.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="gap-f8">
                  <Button variant="outline">Annuler</Button>
                  <Button>Créer</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        </Section>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Boot />
  </React.StrictMode>,
);
