// Presentation-only visibility settings. Hidden panels keep updating, so hiding
// information never changes flight, thruster, autopilot, or docking behavior.
export class ScreenInfo {
  constructor({ onDistanceChange }) {
    this.cleanView = false;
    this.entries = [
      ['Flight instruments', 'flight-info-section', true, 'attitude-info-section'],
      ['Navball', 'navball-panel'],
      ['Fuel & mass', 'fuel-info-section'],
      ['Docking target', 'docking-info-section'],
      ['Mission clock', 'clock-display'],
      ['Controls', 'controls'],
      ['Thrusters', 'thruster-menu'],
      ['Autopilot', 'controller-panel'],
      ['Wall distances', 'distance-info', false]
    ].map(([label, id, enabled = true, ...relatedIds]) => ({ id, label, enabled, panelIds: [id, ...relatedIds] }));

    const container = document.getElementById('simulation-container');
    const toolbar = document.createElement('div');
    toolbar.id = 'view-tools';
    toolbar.setAttribute('aria-label', 'Camera and screen display controls');
    toolbar.setAttribute('role', 'toolbar');
    const menuButton = document.createElement('button');
    menuButton.type = 'button'; menuButton.textContent = 'Screen Info';
    menuButton.setAttribute('aria-controls', 'screen-info-settings');
    menuButton.setAttribute('aria-expanded', 'false');
    const cleanButton = document.createElement('button');
    cleanButton.type = 'button'; cleanButton.textContent = 'Hide Other Info';
    cleanButton.setAttribute('aria-pressed', 'false');
    toolbar.append(menuButton, cleanButton);
    container.appendChild(toolbar);
    this.cleanButton = cleanButton;

    const menu = document.createElement('div');
    menu.id = 'screen-info-settings'; menu.hidden = true;
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Information shown on screen');
    this.entries.forEach(entry => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox'; input.checked = entry.enabled;
      input.setAttribute('aria-controls', entry.panelIds.join(' '));
      entry.input = input;
      input.addEventListener('change', () => {
        entry.enabled = input.checked;
        if (entry.id === 'distance-info') onDistanceChange(entry.enabled);
        this.apply();
      });
      label.append(input, document.createTextNode(entry.label));
      menu.appendChild(label);
    });
    container.appendChild(menu);
    const setOpen = open => {
      menu.hidden = !open;
      menuButton.setAttribute('aria-expanded', String(open));
    };
    menuButton.addEventListener('click', () => { setOpen(menu.hidden); menuButton.blur(); });
    cleanButton.addEventListener('click', () => {
      this.cleanView = !this.cleanView;
      this.apply();
      setOpen(false);
      cleanButton.blur();
    });
    document.addEventListener('pointerdown', event => {
      if (!menu.contains(event.target) && !toolbar.contains(event.target)) setOpen(false);
    });
    // UI keyboard interaction must not fire spacecraft flight shortcuts while
    // the menu is being used. But when the menu is closed (e.g. focus parked
    // on the Screen Info button after Escape), only the keys this UI actually
    // uses are swallowed — backtick flight shortcuts must still reach the
    // simulation, or all of them appear dead until the user clicks away.
    const handleKeys = event => {
      if (event.key === 'Escape') { setOpen(false); menuButton.focus(); return; }
      if (!menu.hidden || event.key === ' ' || event.key === 'Enter' || event.key === 'Tab') {
        event.stopPropagation();
      }
    };
    toolbar.addEventListener('keydown', handleKeys);
    menu.addEventListener('keydown', handleKeys);
    this.apply();
  }

  setEnabled(id, enabled) {
    const entry = this.entries.find(item => item.id === id);
    if (!entry) return;
    entry.enabled = enabled;
    entry.input.checked = enabled;
    this.apply();
  }

  apply() {
    this.entries.forEach(entry => {
      const hidden = this.cleanView || !entry.enabled;
      for (const panelId of entry.panelIds) {
        document.getElementById(panelId)?.classList.toggle('screen-info-hidden', hidden);
      }
      entry.input.disabled = this.cleanView;
    });
    this.cleanButton.textContent = this.cleanView ? 'Show Other Info' : 'Hide Other Info';
    this.cleanButton.setAttribute('aria-pressed', String(this.cleanView));
  }
}
