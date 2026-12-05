document.addEventListener("DOMContentLoaded", () => {
  const search = document.getElementById("material-search");
  const cards = [...document.querySelectorAll(".material-card")];
  const buttons = [...document.querySelectorAll(".filter-button")];
  if (!search || !cards.length) return;

  let activeFilter = "todos";
  function filterMaterials() {
    const term = search.value.trim().toLocaleLowerCase("es");
    let visible = 0;
    cards.forEach(card => {
      const matchesText = card.dataset.search.includes(term) || card.textContent.toLocaleLowerCase("es").includes(term);
      const matchesCategory = activeFilter === "todos" || card.dataset.category === activeFilter;
      card.hidden = !(matchesText && matchesCategory);
      if (!card.hidden) visible++;
    });
    let empty = document.getElementById("no-materials");
    if (!visible && !empty) {
      empty = document.createElement("p");
      empty.id = "no-materials";
      empty.className = "no-results";
      empty.textContent = "No se encontraron materiales con esa búsqueda.";
      document.getElementById("material-grid").appendChild(empty);
    } else if (visible && empty) empty.remove();
  }
  buttons.forEach(button => button.addEventListener("click", () => {
    activeFilter = button.dataset.filter;
    buttons.forEach(item => {
      const selected = item === button;
      item.classList.toggle("active", selected);
      item.setAttribute("aria-pressed", String(selected));
    });
    filterMaterials();
  }));
  search.addEventListener("input", filterMaterials);
});