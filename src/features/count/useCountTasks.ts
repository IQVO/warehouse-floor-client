import { useCallback, useEffect, useState } from "react";
import { inventoryReads, type CountTask } from "../../api/inventoryStorage";
import { useServices } from "../../app/servicesContext";

export type CountList = { state: "loading" } | { state: "failed" } | { state: "done"; tasks: CountTask[] };

/** The OPEN count tasks of a site, read again on demand and whenever a saved command is answered. */
export function useCountTasks(site: string | null): { list: CountList; reload: () => void } {
  const { runner, fetchFn } = useServices();
  const [list, setList] = useState<CountList>({ state: "loading" });
  const [asked, setAsked] = useState(0);
  const reload = useCallback(() => setAsked((n) => n + 1), []);

  useEffect(() => {
    if (site === null) return;
    let live = true;
    void inventoryReads.listOpenCountTasks(site, fetchFn()).then((r) => {
      if (live) setList(r.state === "done" ? { state: "done", tasks: r.data } : { state: "failed" });
    });
    return () => {
      live = false;
    };
  }, [site, asked, fetchFn]);

  // `false`: the answer is not shown here, SettledNotices says it.
  useEffect(
    () =>
      runner.onSettled(() => {
        reload();
        return false;
      }),
    [runner, reload],
  );

  return { list, reload };
}
