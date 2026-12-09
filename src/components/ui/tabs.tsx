import * as TabsPrimitive from "@radix-ui/react-tabs";
import * as React from "react";

import { cn } from "@/lib/utils";

const Tabs = TabsPrimitive.Root;

/**
 * One pill slides under the active tab (translate + size, soft spring) instead of each tab
 * switching its own background. The pill is measured from the active trigger, so wrapped, grid and
 * scrolling lists work alike; the first placement is instant, later ones animate.
 */
const TabsList = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, children, ...props }, ref) => {
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const pillRef = React.useRef<HTMLSpanElement | null>(null);
  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      listRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );

  React.useLayoutEffect(() => {
    const list = listRef.current;
    const pill = pillRef.current;
    if (!list || !pill) return;
    let frame = 0;
    // Transitions are armed one frame after a placement, so a pill that appears (first mount, or a
    // list shown after being hidden) is placed instantly instead of flying in from the corner.
    const arm = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        pill.dataset["ready"] = "true";
      });
    };
    const place = () => {
      const active = list.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (!active || active.offsetWidth === 0) {
        pill.dataset["empty"] = "true";
        delete pill.dataset["ready"];
        return;
      }
      const wasEmpty = pill.dataset["empty"] === "true";
      delete pill.dataset["empty"];
      if (wasEmpty) delete pill.dataset["ready"];
      pill.style.setProperty("--pill-x", `${active.offsetLeft}px`);
      pill.style.setProperty("--pill-y", `${active.offsetTop}px`);
      pill.style.setProperty("--pill-w", `${active.offsetWidth}px`);
      pill.style.setProperty("--pill-h", `${active.offsetHeight}px`);
      if (wasEmpty || pill.dataset["ready"] !== "true") arm();
    };
    place();
    const mutations = new MutationObserver(place);
    mutations.observe(list, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-state"],
    });
    const resizes = new ResizeObserver(place);
    resizes.observe(list);
    for (const tab of list.querySelectorAll('[role="tab"]')) resizes.observe(tab);
    return () => {
      cancelAnimationFrame(frame);
      mutations.disconnect();
      resizes.disconnect();
    };
  }, []);

  return (
    <TabsPrimitive.List
      ref={setRefs}
      className={cn(
        "relative inline-flex h-f34 items-center justify-center rounded-control bg-muted p-f3 text-muted-foreground",
        className,
      )}
      {...props}
    >
      <span
        ref={pillRef}
        aria-hidden
        data-empty="true"
        className="mf-tab-pill rounded-control bg-background shadow-card"
      />
      {children}
    </TabsPrimitive.List>
  );
});
TabsList.displayName = TabsPrimitive.List.displayName;

const TabsTrigger = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      "relative z-10 inline-flex items-center justify-center whitespace-nowrap h-full rounded-control px-f13 py-0 text-sm font-medium ring-offset-background transition-colors duration-[var(--motion-fast)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:text-foreground",
      className,
    )}
    {...props}
  />
));
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

const TabsContent = React.forwardRef<
  React.ElementRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn(
      "mt-f8 ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
      className,
    )}
    {...props}
  />
));
TabsContent.displayName = TabsPrimitive.Content.displayName;

export { Tabs, TabsList, TabsTrigger, TabsContent };
