"use client";

import { List, X } from "lucide-react";
import { createContext, use, useCallback, useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { en } from "@/strings/en";

const ChosenAgain = createContext<() => void>(() => {});

/**
 * For an item of the list that is already open: choosing it again closes the
 * list too, and takes the keyboard to the panel, as choosing another does.
 */
export function useChosenAgain(): () => void {
  return use(ChosenAgain);
}

/**
 * A desk's two parts: its list on the left and what is open on the right.
 * On an upright tablet, narrower than 1024 px (board 4b), the list fills the
 * screen while nothing is open; once something is, it moves behind a button
 * in a bar above the panel, and opens over it from the left. Choosing from it
 * closes it, and the keyboard goes to the panel's heading; an item already
 * open says so with `useChosenAgain`.
 */
export function DeskLayout({ list, title, listName, count = null, open, openKey, who = null, whoLead = en.desk.withYouNow, listWidth = "lg:w-[320px] xl:w-[360px] 2xl:w-[400px]", children }: {
  /** The list, which takes the height and width given here. */
  list: React.ReactNode;
  /** The page's heading while the list fills an upright screen, the panel's being hidden. */
  title: string;
  /** The button's words for the list, such as Waiting. */
  listName: string;
  /** How much the list holds, once known. */
  count?: number | null;
  /** Whether the panel shows something to work on: while not, an upright screen shows the list alone. */
  open: boolean;
  /** What is open: when it changes, the list closes. */
  openKey: string | null;
  /** Whose work is open, named in the bar. */
  who?: string | null;
  whoLead?: string;
  /** The list's width from 1024 px wide. */
  listWidth?: string;
  children: React.ReactNode;
}) {
  const listId = useId();
  const [shown, setShown] = useState(false);
  const drawer = shown && open;
  const listRef = useRef<HTMLDivElement>(null);
  const showButton = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // Something else chosen from the list closes it. Unless the panel took the keyboard as it opened, its heading does.
  const [lastKey, setLastKey] = useState(openKey);
  const [chosen, setChosen] = useState(0);
  if (lastKey !== openKey) {
    setLastKey(openKey);
    setShown(false);
    setChosen(chosen + 1);
  }
  const again = useCallback(() => {
    setShown(false);
    setChosen(known => known + 1);
  }, []);
  useEffect(() => {
    if (chosen === 0 || !window.matchMedia("(max-width: 1023.98px)").matches)
      return;
    const at = document.activeElement;
    if (at && at !== document.body && !listRef.current?.contains(at))
      return;
    const heading = panelRef.current?.querySelector<HTMLElement>("h1");
    if (!heading)
      return;
    if (!heading.hasAttribute("tabindex"))
      heading.setAttribute("tabindex", "-1");
    heading.focus();
  }, [chosen]);

  function closeBack() {
    setShown(false);
    showButton.current?.focus();
  }

  // Open: the keyboard goes into it. Escape, a press outside it, or the keyboard leaving it closes it.
  useEffect(() => {
    if (!drawer)
      return;
    listRef.current?.querySelector<HTMLElement>("[data-close]")?.focus();
    const outside = (target: EventTarget | null) => !listRef.current?.contains(target as Node) && !showButton.current?.contains(target as Node);
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape")
        return;
      setShown(false);
      showButton.current?.focus();
    }
    function onOutside(event: Event) {
      if (outside(event.target))
        setShown(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("focusin", onOutside);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("focusin", onOutside);
    };
  }, [drawer]);

  return (
    <main className="flex min-h-0 w-full flex-1 flex-col gap-3 px-6 py-4 lg:flex-row lg:gap-5">
      {open && (
        <div className="flex flex-none flex-wrap items-center gap-x-4 gap-y-2 lg:hidden">
          <Button ref={showButton} variant="quiet" aria-expanded={drawer} aria-controls={listId} onClick={() => setShown(!drawer)} className="min-h-12 border-2 border-foreground font-bold">
            <List aria-hidden className="size-5" />
            {listName}
            {count !== null && <span className="min-w-7 rounded-full bg-secondary px-2 text-center text-sm leading-6">{count}</span>}
          </Button>
          {who && (
            <span className="text-secondary-foreground">
              {whoLead}
              <strong className="text-foreground">{who}</strong>
            </span>
          )}
        </div>
      )}
      {drawer && <div aria-hidden className="fixed inset-0 z-30 bg-foreground/45 lg:hidden" />}
      <div
        ref={listRef}
        id={listId}
        className={cn(
          "flex min-h-0 flex-col gap-3 lg:static lg:z-auto lg:flex lg:w-auto lg:max-w-none lg:flex-none lg:bg-transparent lg:p-0 lg:shadow-none",
          listWidth,
          !open && "max-lg:flex-1",
          open && !drawer && "max-lg:hidden",
          drawer && "max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:w-[360px] max-lg:max-w-[90%] max-lg:bg-background max-lg:p-3 max-lg:shadow-[8px_0_24px_rgba(15,23,42,0.18)]",
        )}
      >
        {drawer && (
          <Button data-close variant="quiet" className="self-end lg:hidden" onClick={closeBack}>
            <X aria-hidden className="size-4" />
            {en.desk.close}
          </Button>
        )}
        {!open && <h1 className="text-title font-bold lg:hidden">{title}</h1>}
        <ChosenAgain value={again}>{list}</ChosenAgain>
      </div>
      <div ref={panelRef} className={cn("flex min-h-0 min-w-0 flex-1", !open && "max-lg:hidden")}>
        {children}
      </div>
    </main>
  );
}
