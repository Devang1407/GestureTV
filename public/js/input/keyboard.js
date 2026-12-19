// Keyboard input source for direct-navigation mode.
//
// Maps standard DOM key events to TV commands. Only arrows and Enter are
// mapped; these are ordinary KeyboardEvent.key values, not a gesture API.
// Whether the Meta Neural Band produces these exact events in the glasses
// browser is not yet verified (Phase 2).
export const KEY_TO_COMMAND = Object.freeze({
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Enter: 'select',
});

export function createKeyboardInput({ isActive, onCommand, onExit }) {
  const held = new Set();

  function onKeyDown(e) {
    if (!isActive()) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      onExit();
      return;
    }
    const command = KEY_TO_COMMAND[e.key];
    if (!command || e.altKey || e.ctrlKey || e.metaKey) return;
    // Keep the page from scrolling or clicking a focused button.
    e.preventDefault();
    e.stopPropagation();
    // One TV press per physical press: ignore auto-repeat and held keys.
    if (e.repeat || held.has(e.key)) return;
    held.add(e.key);
    onCommand(command, 'keyboard');
  }

  function onKeyUp(e) {
    held.delete(e.key);
  }

  function reset() {
    held.clear();
  }

  window.addEventListener('keydown', onKeyDown, { capture: true });
  window.addEventListener('keyup', onKeyUp, { capture: true });
  window.addEventListener('blur', reset);

  return { reset };
}
