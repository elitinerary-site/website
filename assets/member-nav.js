/* Member menu: signed-in members (a planner/login session in this browser) see
   the member menu and a "Book" button; visitors see the public menu.
   Load in <head> so the right menu shows without a flash. */
(function () {
  var KEY = 'elitinerary.planner.token';
  var root = document.documentElement;
  function sync() { root.classList.toggle('member', !!localStorage.getItem(KEY)); }
  sync();
  // Sign-out links marked with data-signout end the session on any page.
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('[data-signout]');
    if (!a) return;
    e.preventDefault();
    localStorage.removeItem(KEY);
    sync();
  });
  // Planner and login pages change the session themselves: follow along.
  addEventListener('storage', sync);
  var set = Storage.prototype.setItem, rem = Storage.prototype.removeItem;
  Storage.prototype.setItem = function (k) { set.apply(this, arguments); if (k === KEY) sync(); };
  Storage.prototype.removeItem = function (k) { rem.apply(this, arguments); if (k === KEY) sync(); };
})();
