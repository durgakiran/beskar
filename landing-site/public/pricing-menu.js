const pricingMenu = document.querySelector(".pricing-menu");

document.addEventListener("click", (event) => {
  if (!pricingMenu.contains(event.target) || event.target.closest("a")) {
    pricingMenu.open = false;
  }
});

pricingMenu.addEventListener("focusout", (event) => {
  if (event.relatedTarget && !pricingMenu.contains(event.relatedTarget)) {
    pricingMenu.open = false;
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && pricingMenu.open) {
    pricingMenu.open = false;
    pricingMenu.querySelector("summary").focus();
  }
});
