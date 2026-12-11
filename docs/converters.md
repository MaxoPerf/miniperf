# Configuration converters

`jmx2yaml`, `soapui2yaml`, and `swagger2yaml` read a local source and write a miniperf configuration. With no input they print usage. Use `-o` to choose an output path, `-j` for JSON (YAML is the default), `-q` to suppress the success message, and `-l` to append the success message to a log. The default output is the input filename followed by `.yaml` or `.json`. Conversion errors return 1; invalid command options return 2. A conversion does not execute the generated configuration.

These converters currently support a limited subset and fail for several unsupported constructs:

- `jmx2yaml` handles thread groups with HTTP samplers, conditional, loop, while, transaction, once and foreach controllers, raw and form bodies, response and duration assertions, header and cache managers, and common extractors. `-d` writes a copy of the input JMX, replacing an existing dump. The converter reports omitted sampler and listener features, incomplete extractors and nondefault extractor scopes on stderr; those omissions can change the test. Other controllers, sampler children and complex sampler properties may require manual migration. The reference maps a duration assertion to a request timeout; check the resulting behavior for your test.
- `soapui2yaml` handles REST interfaces and test cases with basic HTTP, REST and SOAP requests, properties and contains assertions. `-t` selects a test case by name. Transfer and script steps, complex authentication and some interface details require manual migration.
- `swagger2yaml` handles basic Swagger 2.0 paths, operations and required path, query and header parameters. `--parameter-interpolation` accepts `values`, `variables` or `none`; `--scenarios-from-paths` creates a scenario for each path. Local parameter references and path-level parameters are supported; remote references are not. OpenAPI 3 is not supported. Body schemas are not expanded into sample payloads; variables mode uses a body placeholder.

### JMX conversion warnings

A Stepping Thread Group or Ultimate Thread Group contributes no requests or execution entry to the converted configuration. If the plan also has ordinary thread groups, conversion succeeds for those groups and prints a warning naming each omitted group type. A plan containing only unsupported thread groups fails.

The converter processes children of unsupported control-flow wrappers such as Interleave, Random, Switch, Throughput, Runtime and Critical Section in file order. It warns that the generated requests omit the wrapper’s scheduling, selection or synchronization behavior. When two ordinary groups share a name, both execution entries refer to the last group’s request list. The warning identifies the duplicate name.

Inspect stderr even with `-q`. To preserve plugin scheduling or controller behavior, run the original JMX with the required JMeter plugins.

Review generated requests before running them. Complex security schemes, scripting, schema generation, custom controllers and extraction rules require manual migration. Basic and header API-key security use placeholders that must be replaced with suitable credentials. XML inputs with DTD or entity declarations are rejected.
