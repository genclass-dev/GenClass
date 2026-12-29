import { mount } from "svelte";
import "../_shared/genclass";
import App from "./App.svelte";

mount(App, { target: document.getElementById("app")! });
