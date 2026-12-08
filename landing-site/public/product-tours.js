const tourMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const featureDuration = 8000;

for (const tour of document.querySelectorAll(".workspace-tour")) {
  const choices = Array.from(tour.querySelectorAll(".tour-choice"));
  let visible = false;
  let keyboardFocus = false;
  let timer;

  function canRotate() {
    return visible && !keyboardFocus && !tourMotion.matches && !document.hidden;
  }

  function schedule() {
    clearTimeout(timer);
    if (!canRotate()) return;
    timer = setTimeout(() => {
      if (!canRotate()) return;
      const current = choices.findIndex(choice => choice.checked);
      choices[(current + 1) % choices.length].checked = true;
      schedule();
    }, featureDuration);
  }

  tour.addEventListener("focusin", event => {
    keyboardFocus = event.target.matches(":focus-visible");
    schedule();
  });
  tour.addEventListener("focusout", event => {
    if (tour.contains(event.relatedTarget)) return;
    keyboardFocus = false;
    schedule();
  });
  tour.addEventListener("click", event => {
    if (event.target.closest("label, .tour-choice")) schedule();
  });
  tourMotion.addEventListener("change", schedule);
  document.addEventListener("visibilitychange", schedule);

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) tour.classList.add("tour-entered");
    schedule();
  }).observe(tour.querySelector("label"));
}
