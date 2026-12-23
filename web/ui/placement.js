// Where the app lives on a notched Mac: in the island, or in a panel under its
// menu bar icon. The first launch asks; after that the choice sits in Quick
// Settings. The app shell keeps it. Without a notch there is nothing to
// choose, so neither appears.

const WELCOME = 'view-welcome';

export function createPlacement({ api, views }) {
  const row = document.getElementById('qs-placement');
  const choices = row.querySelector('[role="radiogroup"]');
  const welcome = document.getElementById(WELCOME);
  let placement = null; // { value, asked }
  let island = null;

  // Until there is an answer, opening the island shows the question.
  function ask() {
    if (!placement || placement.asked || !island || island.mode === 'compact') return;
    if (!views.isOpen(WELCOME)) {
      views.open(WELCOME);
      // No choice is preselected, so don't ring the first one.
      document.activeElement?.blur();
    }
    if (island.mode === 'preview') api.setIslandMode('expanded');
  }

  async function refresh() {
    placement = await api.placement();
    row.hidden = !placement;
    for (const button of choices.children) {
      button.setAttribute('aria-checked', String(button.dataset.value === placement?.value));
    }
    ask();
  }

  async function choose(value) {
    if (placement) placement = { value, asked: true };
    if (value === 'menubar') views.reset();
    else views.back();
    await api.setPlacement(value);
    refresh();
  }

  choices.addEventListener('click', (event) => {
    const button = event.target.closest('.segment');
    if (button && button.getAttribute('aria-checked') !== 'true') choose(button.dataset.value);
  });
  welcome.addEventListener('click', (event) => {
    const button = event.target.closest('.welcome-choice');
    if (button) choose(button.dataset.value);
  });
  // Esc puts the question off until the next time the island opens.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !views.isOpen(WELCOME)) return;
    event.stopPropagation();
    api.dismiss();
  }, { capture: true });

  api.onIsland((next) => {
    island = next;
    ask();
    refresh();
  });
  api.onPanelShown(refresh);

  return {
    start(initial) {
      island = initial;
      return refresh();
    },
  };
}
