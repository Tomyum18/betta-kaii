'use strict';
module.exports = (req, res) => require('../_lib/sync').handle(req, res, 'remove-media');
