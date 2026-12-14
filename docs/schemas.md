# Schema catalog

Generated from the offline catalog. Versions describe data formats, independent of package releases. Each schema defines where extra fields are allowed. [Configure an offline YAML editor](journeys.md#configure-an-offline-yaml-editor) for native journeys. Config version selection is out of band to preserve legacy keys.

| ID | Version | Owner | SHA-256 | Change |
| --- | --- | --- | --- | --- |
| error-body-item | 1.0.0 | miniperf | `sha256:db9e18a536e4256dc0ac9dadda86b345a500f85d584bc46786778d2e76803cb4` | Initial numeric v1 evidence format |
| error-body-item | 1.1.0 | miniperf | `sha256:4fd3cea5d8841d0072ac2a6f48164d1ed7346d4e41b77faf1052f20161a7676a` | Add optional per-side body availability |
| error-body-item | 1.2.0 | miniperf | `sha256:dc013b67fb46da1d6309347079deed3c538db977d3afc81e26b65995e7461d46` | Add optional native sample tier and step label to exchange roles. |
| sample-event | 1.0.0 | miniperf-sdk | `sha256:ceca8333b680d034a53c4212fe91be9801c4f6381886d6d87165373cbc16382c` | Initial SDK contract |
| control-command | 1.0.0 | miniperf-sdk | `sha256:1dd46856ab54660fd4b15688f003df82fa4715d8383d8c47e7000f37119c1619` | Initial SDK contract |
| plugin-manifest | 1.0.0 | miniperf-sdk | `sha256:1daf0cd5ba95fd99268cf2b8f2b2b67395a4e58f854d09aad8f87029fad58639` | Initial SDK contract |
| inspect-summary | 1.0.0 | miniperf | `sha256:696545e695c64196be84608eb62e8c24b5a0165d85ad45c6203fa1cd27d9d453` | Initial saved run inspection output |
| inspect-summary | 1.1.0 | miniperf | `sha256:31d28f961480463d41d2aeb23c290261fd2d9206dc98c64a22e60b7f61c5dd64` | Add optional evidence_match to inspected exchanges. The wire discriminator remains 1.0.0. |
| inspect-summary | 1.2.0 | miniperf | `sha256:648142859643c85942714d7d72218b27ff07e54f422d29dcfe9aa1d24c3b1c94` | Add an optional selected sample tier. The wire discriminator remains 1.0.0. |
| inspect-summary | 1.3.0 | miniperf | `sha256:2d11ba1dc44947d142dc1da09b4fcff9d0562bbc174c0fef6b885ad7b8f8f980` | Add an optional original CLI verdict. The wire discriminator remains 1.0.0. |
| saved-run-record | 1.0.0 | miniperf | `sha256:c07faa91ed045692128c5b4b0c7d11c7871fed91cbba7bed7ea47499b7a3885c` | Bind the finalized CLI verdict to a local invocation and its retained result streams. |
| scenario-kpi | 1.0.0 | miniperf | `sha256:4e2df198d92d42f803be780fd13fff65c3d391ebaad17f92eab0554b1f91b4cb` | Initial numeric v1 scenario result |
| scenario-error | 1.0.0 | miniperf | `sha256:53f1a57393e8b7bd7676d6ee2be536f1342d5860fc49dda96157908ef2883021` | Initial numeric v1 scenario result |
| scenario-kpi | 1.1.0 | miniperf | `sha256:d90b35d1d0364176f6770cc0ca0d6b7b589fcb91031e2fc3338c419d73f067ca` | Add optional measured outcome_segments on the saved blended row. Managed transport keeps its v1 outcome rows. |
| scenario-kpi | 1.2.0 | miniperf | `sha256:8ae69109fc819f6c51dd1594731a5d5bd08d187bf24bf5f6561dbb9b0b8117f1` | Document optional runner_id on local mixed-source results. Numeric wire discriminator remains 1. |
| scenario-error | 1.1.0 | miniperf | `sha256:7e7ca24606aef31e635db8bdd45b197e8a295608502a8fe1b297989b65d7ec3a` | Document optional runner_id on local mixed-source results. Numeric wire discriminator remains 1. |
| scenario-error | 1.2.0 | miniperf | `sha256:6d5da1190e37b97f20791a543f659ee747236854eb00a505b59c42d7c95a09b9` | Document the native tier and step dimension on measured error frequencies. |
| scenario-kpi | 1.3.0 | miniperf | `sha256:664e97b31706daa2d4450eec3c71d2136216211c0ed0d6e42afdbfceb5fc1fc0` | Document optional measured avg_ct and avg_lt in seconds and total received bytes on complete populations. |
| scenario-kpi | 1.4.0 | miniperf | `sha256:f3c9552d4998a359a703095d72abef5daee689a83477c882e287fba566fbda9a` | Add optional measured millisecond and thread facets and concurrency partitions for lossless rollups. |
| scenario-kpi | 1.5.0 | miniperf | `sha256:bd453892824826e0e529b93a0eefcc7689b7f01e58f70fbcbcc64d449eb0538f` | Add optional complete native response-code frequencies to measured populations and outcomes. |
| config | 1.0.0 | miniperf | `sha256:5febc86cac459057e6eeb18ffec88de507d2ef01b4566401e60bee0e22d21b2e` | Initial legacy configuration grammar |
| compiled-plan | 1.0.0 | miniperf | `sha256:95e59b4282f92841c112439c41b206e456c91be1ec7dda3f7e4f5d66c1ea530d` | Initial compiled plan |
| native-control-registration | 1.0.0 | miniperf-sdk | `sha256:99b7470eff7c766902645318a20334ad11d9423919299f9d8fd4849c295a85b3` | Initial capability declaration |
| native-control-registration | 1.1.0 | miniperf-sdk | `sha256:521b49622832f2862495bbfbe1c6b49d7bf592e2bfac703fad1ad0c100394943` | Add optional direction restriction |
| mcp-run-review-input | 1.0.0 | miniperf | `sha256:339a51f0b70f8d7a0e0ed80fad98747c4067bf5450cf439c3dedf9fbcf821c39` | Initial version of the opt-in local operator tool input. |
| mcp-run-review-output | 1.0.0 | miniperf | `sha256:975aeb2a4a1d4ed60419904231326f20468833e2ea3edb9c10d98c1892c15082` | Initial version of the opt-in local operator tool output. |
| mcp-run-start-input | 1.0.0 | miniperf | `sha256:5c775fe5ba5ec291ae188b69efdc95be98503a9aaf1ac49b3f4f2e5d44bfa59f` | Initial version of the opt-in local operator tool input. |
| mcp-run-start-output | 1.0.0 | miniperf | `sha256:2b4e4a7e4938657e237150392e44777f6db4574a71c7c45ae424d18ceae6e241` | Initial version of the opt-in local operator tool output. |
| mcp-run-status-input | 1.0.0 | miniperf | `sha256:6920fdb8ee985a879f1abbaca4b9f8046d3e6170a4c5134c4b672ddf2f0b7095` | Initial version of the opt-in local operator tool input. |
| mcp-run-status-output | 1.0.0 | miniperf | `sha256:c33a50a19c52666ee08669b7069ebf3f3ca7246e7caf7c6bd9ec4b2626e5d11b` | Initial version of the opt-in local operator tool output. |
| mcp-run-control-input | 1.0.0 | miniperf | `sha256:fd9311943df9720eb7daa1d775fbdd08f01f3c6297eadcd5749549a3853e4a19` | Initial version of the opt-in local operator tool input. |
| mcp-run-control-output | 1.0.0 | miniperf | `sha256:9cc8dd50a478d5ace516769d84622da7d339d912d02afb1dbe24566dac0cb43c` | Initial version of the opt-in local operator tool output. |
| mcp-run-cancel-input | 1.0.0 | miniperf | `sha256:9d9f16e25de828875cad12d0d5fa347be4271fb1bdb28b8487ccb1fcabd92b0a` | Initial version of the opt-in local operator tool input. |
| mcp-run-cancel-output | 1.0.0 | miniperf | `sha256:ee9321c0d558e758cbfaf7843219e740f501904d16916302bfc67ad236f2567f` | Initial version of the opt-in local operator tool output. |
| mcp-cloud-review-input | 1.0.0 | miniperf | `sha256:86dcac19e2be508a7e92404fdeb8eea99f1d62454242734ee24312ff35751161` | Initial version of the opt-in cloud transfer tool input. |
| mcp-cloud-review-input | 1.1.0 | miniperf | `sha256:668d238809239737a698b3e959577acec58ef0dcd929052b486396b3b761c149` | Review fixed MCP resource approval with schemaVersion 1.1.0. |
| mcp-cloud-review-input | 1.2.0 | miniperf | `sha256:166a7dd74abbd2529b8fd229e44842b5bb57e833014c0719e4419ca361f957d1` | Include inspected resource names, versions, tunnel aliases and call sites with schemaVersion 1.2.0. |
| mcp-cloud-review-input | 1.3.0 | miniperf | `sha256:6fff0086640344aebecdfab0a9d77cd17ecae4b381ccb31001126cce9b887940` | Inspect ordered load regions, worker counts and weights with schemaVersion 1.3.0. |
| mcp-cloud-review-output | 1.0.0 | miniperf | `sha256:689015a72366e817b0ccc3c33bf832f3002d155079548f2c7bba6edc922835ab` | Initial version of the opt-in cloud transfer tool output. |
| mcp-cloud-review-output | 1.1.0 | miniperf | `sha256:639f703fa544ba506d750d11964c7a01e1ffacc5a26b43df3ec2f719959a2cdc` | Review fixed MCP resource approval with schemaVersion 1.1.0. |
| mcp-cloud-review-output | 1.2.0 | miniperf | `sha256:b2e91a71427bb9556579bf81f06136b88e7f88f42ea7e21c8a55bc3ba4c21c83` | Include inspected resource names, versions, tunnel aliases and call sites with schemaVersion 1.2.0. |
| mcp-cloud-review-output | 1.3.0 | miniperf | `sha256:8da5f9b2bf66a9cc26555958022224d4aac3d0ce9191bad2fbdab79e20010974` | Inspect ordered load regions, worker counts and weights with schemaVersion 1.3.0. |
| mcp-cloud-sources-input | 1.0.0 | miniperf | `sha256:500e6297ae18bfe22b1b0f2899ff31070542c5056e3f108cd712b9d0c4a09cf3` | Initial version of the opt-in cloud transfer tool input. |
| mcp-cloud-sources-output | 1.0.0 | miniperf | `sha256:a610f4334853656c2bfecb246e4954281fab98f9210ca51a73313cf59026910e` | Initial version of the opt-in cloud transfer tool output. |
| mcp-cloud-compile-input | 1.0.0 | miniperf | `sha256:6a457c27fb12fbc7d7c87223b052a8d2be79c802389602a0ae09dc1335543836` | Initial version of the opt-in cloud transfer tool input. |
| mcp-cloud-compile-output | 1.0.0 | miniperf | `sha256:6f63f26f8066c5e74c0f9158d2c6add52e5e571c467a1f76824b4470dc37e531` | Initial version of the opt-in cloud transfer tool output. |
| mcp-cloud-compile-status-input | 1.0.0 | miniperf | `sha256:67d1ce7f5654709ea87b7b01c13811e37b1c7204c80a4f59f64b9ef873f82415` | Initial version of the opt-in cloud transfer tool input. |
| mcp-cloud-compile-status-output | 1.0.0 | miniperf | `sha256:4e1469c2b59d01a110c5c29b1a4ac951b06765833fa4d99899998cda73d6032d` | Initial version of the opt-in cloud transfer tool output. |
| mcp-cloud-run-input | 1.0.0 | miniperf | `sha256:4c8483b41938418585ba417f294c36abe980233c1f55faf051171f037901ffab` | Initial version of the opt-in cloud transfer tool input. |
| mcp-cloud-run-output | 1.0.0 | miniperf | `sha256:735aae415b8750ce995dd9ce42e1f246773ea5e9a89406bcb1bf0ee019b690ee` | Initial version of the opt-in cloud transfer tool output. |
| mcp-cloud-cancel-input | 1.0.0 | miniperf | `sha256:c8075fee01f8b73cd88d47242de3c0bb325844532d79f75d914c89c773ed1166` | Initial version of the opt-in cloud transfer tool input. |
| mcp-cloud-cancel-output | 1.0.0 | miniperf | `sha256:87e67074d3d7b352151dde7b311e4fca9e79f1e22971bf11a8766554caddc4ed` | Initial version of the opt-in cloud transfer tool output. |
| mcp-cloud-preview-input | 1.0.0 | miniperf | `sha256:81b82337b2d9ee7cff003e8d947bc86808689c223b1af1a11a384c021caebba7` | Initial version of the opt-in cloud transfer tool input. |
| mcp-cloud-preview-output | 1.0.0 | miniperf | `sha256:2b81db0e4192228fca28340f5e105507f299af617a687c2287b1827374b4038d` | Initial version of the opt-in cloud transfer tool output. |
| mcp-cloud-status-input | 1.0.0 | miniperf | `sha256:3724afdc2c2560cb0e1d73ee7c244308735156b40a324acefdc302d2e0cead12` | Initial version of the opt-in cloud transfer tool input. |
| mcp-cloud-status-input | 1.1.0 | miniperf | `sha256:c7f6662f4667b80936210cf66a512ecfc67ff7465e9d7f8d674d0457889db840` | Opt in to the managed load capture decision with schemaVersion 1.1.0. |
| mcp-cloud-status-output | 1.0.0 | miniperf | `sha256:dd75ec9044f0888a35547b9f349524a0330b03e49ba5d6a0fb01c38d2bffc7f1` | Initial version of the opt-in cloud transfer tool output. |
| mcp-cloud-status-output | 1.1.0 | miniperf | `sha256:71d5e5dbd3f89935de8b7cb41104f9b4dd7448be9d3e7e3baeadd531f54ceebc` | Opt in to the managed load capture decision with schemaVersion 1.1.0. |
| mcp-cloud-apply-input | 1.0.0 | miniperf | `sha256:2f565d833a4ae8c2c67823f43f47db00ea57aead49435ce80fd65655eca5a12e` | Initial version of the opt-in cloud transfer tool input. |
| mcp-cloud-apply-output | 1.0.0 | miniperf | `sha256:14436da0654ff0d9eae3d1820bdfdffdaa0e5fac881d104d346339e47a6f29f0` | Initial version of the opt-in cloud transfer tool output. |
| mcp-free-runtime-allowance-input | 1.0.0 | miniperf | `sha256:da994379e256c2613683dde000acb36950f7e47237f2ea7127b13359d6d2a9a2` | Initial version of the opt-in local operator tool input. |
| mcp-free-runtime-allowance-output | 1.0.0 | miniperf | `sha256:c6d674df4693b26e37d82e7fb4dc09c2362cb455647167b5afd8401e4de65c8d` | Initial version of the opt-in local operator tool output. |
| mcp-journey-debug-snapshot-input | 1.0.0 | miniperf | `sha256:e12d34a18df01c6ed3c8a91b64e026db36848bb41e11114f7c24936972d2bea3` | Initial version of the opt-in browser debug tool input. |
| mcp-journey-debug-snapshot-output | 1.0.0 | miniperf | `sha256:9fd4688f01c22759f07c4c057c8a5f8160427d30e4a5540d28416c1c3fb28d7f` | Initial version of the opt-in browser debug tool output. |
| mcp-journey-debug-start-input | 1.0.0 | miniperf | `sha256:a60c169ec87a14bd3ba3e047ffb5dfbfdd6f9c71889648d433441eb8b78c324d` | Initial version of the opt-in browser debug tool input. |
| mcp-journey-debug-start-output | 1.0.0 | miniperf | `sha256:6aa34f2d330618df3423e1d38d84469e7f17e174d62193bf41002f5f7d2eb100` | Initial version of the opt-in browser debug tool output. |
| mcp-journey-debug-status-input | 1.0.0 | miniperf | `sha256:2f830ddb8300603157475a34031d9b9d51fc7eb4c05d4cfabeb46829d017f958` | Initial version of the opt-in browser debug tool input. |
| mcp-journey-debug-status-output | 1.0.0 | miniperf | `sha256:23a082d9342ea24752679fb5a289ac0cd58912f6efdf929b95be2299cebeb9ae` | Initial version of the opt-in browser debug tool output. |
| mcp-journey-debug-control-input | 1.0.0 | miniperf | `sha256:9a07e59055b6a95ef828a7e8cf520ab6bf1290f51594532ad39eb5a07211ae82` | Initial version of the opt-in browser debug tool input. |
| mcp-journey-debug-control-output | 1.0.0 | miniperf | `sha256:bf6bdd3affb0d7a35901d6ad9e0fa0557989bb1800a4e41a02cc38535637ee0a` | Initial version of the opt-in browser debug tool output. |
| mcp-journey-ai-debug-start-input | 1.0.0 | miniperf | `sha256:7cdaccbea4140b5929b5806a89776f72e6b44a2c231488ff33aa84fc2bca6878` | Initial version of the opt-in local operator tool input. |
| mcp-journey-ai-debug-start-output | 1.0.0 | miniperf | `sha256:b1c5a3b9b1a274961845a6af036c54a2695610003480614aa1fa12de8fdc842d` | Initial version of the opt-in local operator tool output. |
| mcp-journey-ai-debug-status-input | 1.0.0 | miniperf | `sha256:db67bdd37e107a83d89c799a404e56e9451120aa063ff260d8f75f059d8d077f` | Initial version of the opt-in local operator tool input. |
| mcp-journey-ai-debug-status-output | 1.0.0 | miniperf | `sha256:eaad37474709440d41c43e9aed2533e37caac782f3e317c05a37d6b7bce2aee9` | Initial version of the opt-in local operator tool output. |
| mcp-journey-ai-debug-control-input | 1.0.0 | miniperf | `sha256:8797e808e4177aa4f1e29c52201fce132767c96dba2f006ebc6e0e1a3fbef138` | Initial version of the opt-in local operator tool input. |
| mcp-journey-ai-debug-control-output | 1.0.0 | miniperf | `sha256:7deb5811a8a0319c93270e22929eb1bad0d00376c5212292e82d20533e05a2b4` | Initial version of the opt-in local operator tool output. |
| live-control-config | 1.0.0 | miniperf | `sha256:2cdb95e49b9ef17002baf6711b41d6ba05448c73fbdaba75c6bc32a13a267776` | Initial explicit control configuration |
| cohort-control-config | 1.0.0 | miniperf | `sha256:d3868763294017d98d5ced8a94316bd3d04e10cd539a7f04ecb1623abd0ee9b4` | Initial explicit control configuration |
| vegeta-cohort-control-config | 1.0.0 | miniperf | `sha256:c32436ff36e0c24bbb563d77773b1e279153160e54687ba4173a12ea077e2531` | Initial explicit control configuration |
| locust-live-control-config | 1.0.0 | miniperf | `sha256:cd0d2235784aabb9d6e40c7ce6b4f30f2c49eb32512c9ba2ee675389417a0336` | Initial explicit control configuration |
| live-control-config | 1.1.0 | miniperf | `sha256:b485efbd782a820efd9c2400d4f21aff66d25cac9a4de1f13a13705432814d65` | Allow camelCase and kebab-case in the MiniPerf control wrapper. |
| cohort-control-config | 1.1.0 | miniperf | `sha256:d735cf9761dee5b71d93449f11d0069150dca1730618f4a31a890ec8f4a1ff68` | Allow camelCase and kebab-case in the MiniPerf control wrapper. |
| vegeta-cohort-control-config | 1.1.0 | miniperf | `sha256:c1927691aa3b9331374e1cc46d1b95d1ee25a5274b88ba6a0bf7a3244fbb3c7c` | Allow camelCase and kebab-case in the MiniPerf control wrapper. |
| locust-live-control-config | 1.1.0 | miniperf | `sha256:42c92c5d15392f352f19d95cb9a745f675f432d090dea4619d6daed859848b97` | Allow camelCase and kebab-case in the MiniPerf control wrapper. |
| scenario-kpi-untimed | 1.0.0 | miniperf | `sha256:d2519d3fa2973178fc6a65d4174ff8f60d028d694043cbe8b9d8c692411a1009` | Initial separate sidecar for outcomes with unavailable duration |
| mcp-read-tool | 1.0.0 | miniperf-sdk | `sha256:0e2eaf439b2123b335389dfe115abd7e992c1d4e8d4d5f89d6ad7f9689806238` | Initial read-only tool metadata and scalar option schemas |
| panel-selection | 1.0.0 | miniperf-sdk | `sha256:8f4d46f95b12af5400a09e60f32bb1c8eb5e2679da66297983da9334160597d4` | Initial versioned terminal selection with filtered counts and HDR percentiles |
| inference-request | 1.0.0 | miniperf-sdk | `sha256:33cd1397c7f6ae53a862fabd4b9190adb894dcb32dc6bbf11f054445bae1e605` | Initial reviewed inference request. SDK version 1.0 uses a combined 64 KiB UTF-8 prompt and context budget. |
| inference-event | 1.0.0 | miniperf-sdk | `sha256:595b2d182de4b01037bb4266b4bc054128874106d46e19a1cd720715dd7352d9` | Initial SDK text, tool proposal and completion events. The enclosing request selects the version. |
| inference-failure | 1.0.0 | miniperf-sdk | `sha256:d287ca74ca1a2fb00fe2243a217c1a4a0aa8820c1056d598cbc24b5487f66fb6` | Initial enumerable code of a serialized SDK InferenceFailure. |
| journey-project | 1.17.0 | miniperf | `sha256:3f426b6020c452e00f7f4628abb626bf97fc7cecf1c7b1a7299a5fcaa723c391` | Reference a complete header mapping at project or scenario scope. |
| journey-project | 1.16.0 | miniperf | `sha256:ad241d3cd10fe4ba5e691eb908f3d99e552e6bdba759eb25660f07bde4dc25cf` | Set rampWorkers to ramp HTTP users independently per worker and reserve each first iteration. |
| journey-project | 1.15.0 | miniperf | `sha256:8550800457ef33b2d5732996ee6020ccd45c9b3e9051144c082dd40c6743e949` | Run a fixed HTTP scenario with k6, JMeter, Locust or Gatling. |
| journey-project | 1.14.0 | miniperf | `sha256:6e3da4d5d8a56f65f66e206a6b04d00fbba71c686d4635c4c5a5956101b74772` | Allow reviewed waits and key presses to use ordered locator lists or named page elements. |
| journey-project | 1.13.0 | miniperf | `sha256:0b960cbd48b80941c6854f4ecd7b8a1b8c8bde358bba271290810e21b8e08d70` | Bind MCP servers to named tunnel origins and fixed paths. |
| journey-project | 1.12.0 | miniperf | `sha256:bbe2f86079769b43ed4d3e89365305bf6d0e5759a326dd0fee7fa6e710a3f80d` | Bind a named method to a fixed MCP text resource. |
| journey-project | 1.11.0 | miniperf | `sha256:642834bda353cf76a51cdeebe00c4e5437a7f6820cce2ca5ac95912bb0c532af` | Fetch required tool results before runtime AI decisions. |
| journey-project | 1.10.0 | miniperf | `sha256:1c0e12a024f82c180293a0f7c250423aee0fa85a9b6d4fddda5a872be3cc263e` | Default omitted runtime AI actions to assert, including shorthand instructions and inherited runtime mode. |
| journey-project | 1.9.0 | miniperf | `sha256:a5ab32fb256249ab8ac24bf916c363f289f65eb523c713e319b559ddcfa4c7fd` | Allow bounded retries for specified transient HTTP statuses on bodyless GET and HEAD requests. |
| journey-project | 1.8.0 | miniperf | `sha256:fa0150a2dab8f771a1bdfda22e449d9886e5f67373fc9128b5d8aae2cdda5c42` | Mix inline guidance and file references in directives. |
| journey-project | 1.7.0 | miniperf | `sha256:62fada4da0160882d47232a36655c6aeeb24e1585b8c072d5486351e1049f775` | Allow explicit generation of synthetic public form data at compile time. |
| journey-project | 1.6.0 | miniperf | `sha256:073d912ce88581a34a6fcd5ed050379428dcb89ebee75c81942a65959ab90f70` | Bind approved public fixture data to generated form fields by CSS ID. |
| journey-project | 1.5.0 | miniperf | `sha256:dc811742d0a629085c7c28014d51899240bb778a8ef1005a5c0d78bbb468e709` | Replay reviewed navigation, key presses and waits alongside other compiled AI actions. |
| journey-project | 1.4.0 | miniperf | `sha256:7bf83e4c6be0c7eebe5045ae60b856e3c354b90e3a5c36f5074e48978135a770` | Require an ordered action list for a generated AI instruction when ai.action is an array. |
| journey-project | 1.3.0 | miniperf | `sha256:9c34f949812d26826fb56412efb090fe46a86e8362e28ae792e6d5647587f9b7` | Accept camelCase and kebab-case for native YAML keys. Use each option once per mapping. |
| journey-project | 1.2.0 | miniperf | `sha256:b93227d20494ee6e3ff789615756d47d89f1b13adaa5927775b1f0fb480e874e` | Allow timed journeys to start below their reserved concurrency and resize live. |
| journey-project | 1.1.0 | miniperf | `sha256:8ee436a9d5192f2f1e5e9b99dcebefd18ba14de7ac3caaf78f4b30c89197cb80` | Allow ordered compiled actions with optional child IDs and repeated assertions. |
| journey-project | 1.0.0 | miniperf | `sha256:3a52462c17ab9dfe7e8747ed632f189c0f169873f0b0f12ca8c116daf3e5a288` | Initial offline structural completion and validation for native journey YAML. |
| journey-lock | 1.2.0 | miniperf | `sha256:e4e21f307d3dbd04008bc1250ce17ccff18c75d9b25e6e8bf2be5fe421a1c0bf` | Allow a compiler to defer one visual assertion to a runtime evaluator. |
| journey-lock | 1.1.0 | miniperf | `sha256:5012024b6ac00cbeec3f87a0578cca2b9fff2ef33d323848a6e36ba3bd61c5b3` | Allow ordered locator alternatives on generated clicks, typing and text assertions. |
| journey-lock | 1.0.0 | miniperf | `sha256:68bd54e986e3efd2d4aa7f35a01eeac7e0ba12db839df4f482f55168f0f3eb5d` | Compiled actions, source and output hashes, dependency pins, inactive actions and live selections. |
| journey-bundle | 1.0.0 | miniperf | `sha256:d8d253f7707a4e191c0d737b3e1193be52f051a764faddccd2d182bd4000e8f2` | Portable project files, binding names, entry and reviewed revision. |
| journey-plan | 1.0.0 | miniperf | `sha256:348bc282dac093a1c94748799d3102da3099f0b6f0a760ab76229e0a82da9fe8` | Initial plan JSON output. |
| journey-compile | 1.0.0 | miniperf | `sha256:60390e5ec1a8ae6b59c39dfafe3608cadd23e307555d95be55c1fb067d617b60` | Initial compile JSON output. |
| journey-native-summary | 1.0.0 | miniperf | `sha256:ba79417d1f56cf33a3882a385ca60a3211c824e6eea4b8a176d87e69254cb9e4` | Initial plan and compile --executor JSON output. |
| journey-correlation-plan | 1.0.0 | miniperf | `sha256:bb0bf1fb18b10383f6e7ec504e414a518784d4e622f3264232fb03e941ad0367` | Initial plan --correlate JSON output. |
| journey-correlation-compile | 1.0.0 | miniperf | `sha256:5297518f4f43d84e0e2177e2bc1a131176420c647a12865abf58e1e3a9c05ae6` | Initial compile --correlate JSON output. |

Numeric wire discriminators remain numeric; semantic byte limits and per-outcome requirements are checked by the runtime validator. Historical fixture sets under `schemas/fixtures` are synthetic baseline examples, not evidence of released peers.
