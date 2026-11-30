(() => {
  const header = document.querySelector(".head");
  const update = () => header.classList.toggle("scrolled", window.scrollY > 0);
  window.addEventListener("scroll", update, { passive: true });
  update();
})();
