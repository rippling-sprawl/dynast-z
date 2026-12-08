// Shared league tab bar component
const LEAGUE_TABS = [
  { label: 'Scout', suffix: '/scout' },
  { label: 'Rosters', suffix: '/rosters' },
  { label: 'Schedule', suffix: '/schedule' },
  { label: 'Trades', suffix: '/trades' },
  { label: 'Contracts', suffix: '/contracts' },
  //{ label: 'Power Rankings', suffix: '/power' },
];

function initTabBar(leagueId) {
  const currentPath = window.location.pathname.replace(/\/$/, '');
  const tabBar = document.getElementById('tab-bar');
  if (!tabBar) return;

  tabBar.innerHTML = LEAGUE_TABS.map(t => {
    const href = `/league/${leagueId}${t.suffix}`;
    const isActive = currentPath === href ? ' active' : '';
    return `<a class="tab${isActive}" href="${href}">${t.label}</a>`;
  }).join('');

  // On a phone the strip scrolls sideways; a tab past the edge would leave the
  // page with no visible active tab.
  const active = tabBar.querySelector('.tab.active');
  if (active && tabBar.scrollWidth > tabBar.clientWidth) {
    tabBar.scrollLeft = active.offsetLeft + active.offsetWidth - tabBar.clientWidth;
  }
}
