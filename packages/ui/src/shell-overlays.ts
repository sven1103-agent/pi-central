/**
 * The shell's overlay policy, kept separate from the individual surface components.
 *
 * A surface can own the keyboard without being a true modal, and a rail drawer can cover the
 * workspace without owning the rail's own arrow-key navigation. Keeping those two decisions
 * together prevents shortcuts, the rail, and the notice stack from developing different rules.
 */
export interface ShellOverlayState {
  /** True modal dialogs and covering sheets, including Settings, shortcuts, and the directory picker. */
  modal: boolean;
  /** The non-modal session overview sheet. */
  overview: boolean;
  /** The summoned rail drawer below the breakpoint, or the pinned rail preview above it. */
  railDrawer: boolean;
  /** A full-page Box setup or first-session surface. */
  setupPage: boolean;
}

export interface ShellOverlayPolicy {
  /** Whether shell shortcuts and the rail's global navigation must stand down. */
  keyboardOwned: boolean;
  /** Whether notices must stay out of the surface that owns the window. */
  noticesHidden: boolean;
}

export function shellOverlayPolicy(state: ShellOverlayState): ShellOverlayPolicy {
  const keyboardOwned = state.modal || state.overview || state.setupPage;
  return {
    keyboardOwned,
    // Setup pages disable shell shortcuts separately; notices remain useful there.
    noticesHidden: state.modal || state.overview || state.railDrawer,
  };
}
