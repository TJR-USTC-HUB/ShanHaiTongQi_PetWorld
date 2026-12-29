/* One mobile shell for current links and bookmarks from retired phone pages. */
(() => {
  const ownerViews = new Set(["home", "publish", "agreement", "progress", "report", "archive", "profile", "orders"]);
  const sitterViews = new Set(["tasks", "line", "sitterProfile"]);
  const initial = new URL(location.href);
  const requestedView = initial.searchParams.get("view");
  const requestedConversation = initial.searchParams.get("conversationId");

  function viewForRole(view, role) {
    if (role === "sitter") {
      if (sitterViews.has(view)) return view;
      return view === "profile" ? "sitterProfile" : "tasks";
    }
    if (ownerViews.has(view)) return view;
    return view === "sitterProfile" ? "profile" : "home";
  }

  // 路径已经能唯一表示这个视图时，不要再往 query 里追一份 ?view=xxx。
  // 否则 archive-bridge 的 syncUrl 把路径改成 /mobile/archive 之后，任何一次重渲染
  // 都会再把 ?view=archive 写回去，URL 在两种形态间反复横跳（也把引导的「上一步」带偏）。
  const viewToSectionPath = { home: "home", progress: "service", publish: "publish", archive: "archive", profile: "me", tasks: "sitter", line: "sitter", sitterProfile: "sitter" };

  function writeLocation(view) {
    // The path-based owner shell pushes one complete URL in archive-bridge.
    // Replacing the old entry here would also change the browser's Back destination.
    if (window.__MOBILE_ROUTE_CONFIG__ && appState.role === "owner") return;
    const url = new URL(location.href);
    const section = viewToSectionPath[view];
    const impliedByPath = Boolean(section) && url.pathname.replace(/\/+$/, "") === `/mobile/${section}`;
    // An order link already identifies the progress view. Keep it compatible.
    if (view === "home" || impliedByPath || (view === "progress" && url.searchParams.has("orderId"))) url.searchParams.delete("view");
    else url.searchParams.set("view", view);
    if (appState.role === "sitter") {
      url.searchParams.delete("orderId");
      url.searchParams.delete("conversationId");
    }
    history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }

  const previousNavigate = navigateTo;
  navigateTo = function (page) {
    const view = viewForRole(page, appState.role);
    previousNavigate(view);
    writeLocation(view);
  };

  // Order cards and confirmed actions also change views without navigateTo.
  const previousRender = renderCurrentPage;
  renderCurrentPage = function () {
    previousRender();
    writeLocation(appState.currentPage);
  };

  const previousSetRole = setRole;
  setRole = function (role, restoreView = false) {
    const requested = restoreView ? requestedView || new URL(location.href).searchParams.get("view") : null;
    previousSetRole(role);
    const view = viewForRole(requested || appState.currentPage, role);
    if (view !== appState.currentPage) previousNavigate(view);
    writeLocation(view);
  };

  // 会话上下文可能在 /mobile?view=publish&conversationId= 上，也可能在新路径 /mobile/publish?conversationId= 上，
  // 两种都要认，否则从地址簿选完地址回来会掉进一条新建的空会话。
  const requestedSection = initial.pathname.match(/^\/mobile\/([a-z]+)\/?$/i)?.[1]?.toLowerCase();
  if (requestedConversation && (requestedView === "publish" || requestedSection === "publish")) {
    window.petWorldOwner.pinnedConversationId = requestedConversation;
  }
  window.PetWorldNavigation = {
    initialView() { return viewForRole(requestedView || "home", appState.role); },
    currentView() {
      const url = new URL(location.href);
      if (url.pathname.replace(/\/+$/, "") === "/mobile/publish") return "publish";
      return viewForRole(url.searchParams.get("view") || (url.searchParams.has("orderId") ? "progress" : "home"), appState.role);
    },
  };
})();
