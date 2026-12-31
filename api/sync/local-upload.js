'use strict';
module.exports = (req, res) => require('../_lib/sync').handle(req, res, 'local-upload');
