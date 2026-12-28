import {FujitsuEngine} from './dist/fujitsu.js';
import {makeTable} from './dist/ch340.js';
console.log(JSON.stringify(makeTable(new FujitsuEngine())));
