/* One mobile shell for current links and bookmarks from retired phone pages. */
(() => {
  const ownerViews = new Set(["home", "publish", "agreement", "progress", "report", "archive", "profile"]);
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

  function writeLocation(view) {
    const url = new URL(location.href);
    // An order link already identifies the progress view. Keep it compatible.
    if (view === "home" || (view === "progress" && url.searchParams.has("orderId"))) url.searchParams.delete("view");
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

  if (requestedConversation && requestedView === "publish") {
    window.petWorldOwner.pinnedConversationId = requestedConversation;
  }
  window.PetWorldNavigation = {
    initialView() { return viewForRole(requestedView || "home", appState.role); },
    currentView() {
      const url = new URL(location.href);
      return viewForRole(url.searchParams.get("view") || (url.searchParams.has("orderId") ? "progress" : "home"), appState.role);
    },
  };
})();
