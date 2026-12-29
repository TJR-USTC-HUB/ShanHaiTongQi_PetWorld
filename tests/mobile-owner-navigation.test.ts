import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

// Run both browser wrappers in shell order. A unit test of either wrapper alone
// misses the earlier render replacing the entry that Back should return to.
function mobileShell(path: string) {
  const location = new URL(path, "http://localhost");
  const entries = [location.href];
  const owner = { loading: true, pets: [], selectedOrderId: "", orderFilter: "ALL", orderPanel: "", detailTab: "" };
  const appState = { role: "owner", currentPage: "home" };
  let pop = () => {};
  const context = {
    URL, URLSearchParams, location, appState, petWorldOwner: owner,
    __MOBILE_ROUTE_CONFIG__: { role: "owner" },
    history: {
      pushState(_state: unknown, _title: string, target: string) {
        location.href = new URL(target, location).href;
        entries.push(location.href);
      },
      replaceState(_state: unknown, _title: string, target: string) {
        location.href = new URL(target, location).href;
        entries[entries.length - 1] = location.href;
      },
    },
    addEventListener(name: string, callback: () => void) {
      if (name === "popstate") pop = callback;
    },
    document: { addEventListener() {}, querySelector: () => null },
    setRole() {},
    renderCurrentPage() {},
    renderArchivePage: () => "",
    navigateTo(page: string) {
      appState.currentPage = page;
      context.renderCurrentPage();
    },
  };
  Object.assign(context, { window: context });
  for (const script of ["pet-world-navigation.js", "mobile-v2/archive-bridge.js"]) {
    runInNewContext(readFileSync("public/" + script, "utf8"), context);
  }
  function back() {
    entries.pop();
    location.href = entries[entries.length - 1];
    pop();
  }
  return { ...context, owner, entries, back };
}

describe("owner mobile history", () => {
  it("retains the agreement order while initial data is loading", () => {
    const shell = mobileShell("/mobile/publish?view=agreement&orderId=older");
    shell.navigateTo("agreement");
    expect(shell.location.searchParams.get("orderId")).toBe("older");
    expect(shell.entries).toHaveLength(1);
  });

  it("returns from a report to that order's selected detail tab", () => {
    const shell = mobileShell("/mobile/service?orderId=chosen&panel=details&section=report");
    Object.assign(shell.owner, { loading: false, selectedOrderId: "chosen" });
    shell.navigateTo("report");
    expect(shell.location.searchParams.get("view")).toBe("report");
    expect(shell.location.searchParams.has("panel")).toBe(false);
    expect(shell.entries).toHaveLength(2);
    shell.back();
    expect(shell.location.searchParams.get("orderId")).toBe("chosen");
    expect(shell.appState.currentPage).toBe("progress");
    expect(shell.owner).toMatchObject({ orderPanel: "details", detailTab: "report" });
  });

  it("restores filters without carrying order or pet parameters between sections", () => {
    const shell = mobileShell("/mobile/service?view=orders&filter=PAY");
    shell.owner.loading = false;
    expect(shell.owner.orderFilter).toBe("PAY");
    shell.navigateTo("archive");
    expect(shell.location.search).toBe("");
    shell.owner.orderFilter = "ALL";
    shell.back();
    expect(shell.appState.currentPage).toBe("orders");
    expect(shell.owner.orderFilter).toBe("PAY");
  });
});
