import { createElement } from 'lwc';
import ClaimDesk from 'c/claimDesk';
document.querySelector('main').appendChild(createElement('c-claim-desk', { is: ClaimDesk }));
document.querySelector('#reset').addEventListener('click', () => location.reload());
