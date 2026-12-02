// What web/admin/index.html loads: the admin page, as app.ts is the map's.
import { createAdmin } from './admin.ts';
import { $ } from './ui.ts';

createAdmin($('#admin'));
