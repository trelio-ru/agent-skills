// The signed renderer depends only on Node built-ins. CI must not download
// anything or create a browser profile when preparing the provider package.
if (!["package", "test"].includes(process.argv[2])) process.exitCode = 2;
