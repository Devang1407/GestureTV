// On-screen button input source. Any element with data-command sends it.
export function createButtonInput({ root, onCommand }) {
  root.addEventListener('click', (e) => {
    const button = e.target.closest('[data-command]');
    if (!button || !root.contains(button)) return;
    onCommand(button.dataset.command, 'button');
  });
}
