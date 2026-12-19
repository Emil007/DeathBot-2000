// Wird vor jedem Test geladen (test/run.js): Tests dürfen nie echt ins Netz.
// Jeder HTTP-Aufruf über axios, der nicht im Test gemockt ist, scheitert sofort
// wie ein Netzwerkfehler – der Code muss das ohnehin sauber abfangen.
const axios = require("axios");
axios.defaults.adapter = async (config) => {
  const err = new Error(`network disabled in tests: ${config.method?.toUpperCase()} ${config.url}`);
  err.code = "ENETUNREACH";
  err.config = config;
  throw err;
};
