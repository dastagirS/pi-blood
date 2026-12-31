if (new URL(process.argv[2]).hostname === "127.0.0.1") await fetch(process.argv[2]).then((page) => page.text()).catch(() => {});
