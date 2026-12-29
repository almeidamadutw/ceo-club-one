# Acesso central do CEO Club Hub

O Hub usa um cookie de sessão exclusivo de sua origem. A conta guarda o login, o setor principal, os setores adicionais e os vínculos aprovados com cada aplicativo. O conjunto de setores determina quais aplicativos podem ser vinculados. Cada vínculo identifica o perfil local por UUID, o papel e as unidades permitidas. As unidades devem usar o identificador estável que o aplicativo valida. Um array vazio não concede acesso a dados de unidades. A autorização operacional continua sendo verificada no sistema que atende a requisição.

## Favoritos dos aplicativos

Ao abrir um aplicativo pela lateral, o Hub mostra o andamento da conexão, da confirmação de acesso e da abertura do painel. Se uma etapa levar 12 segundos, **Tentar novamente** fica disponível. É possível continuar aguardando. Ao escolher tentar de novo, o Hub inicia uma entrada nova sem reutilizar o código anterior.

Cada etapa tem seu próprio limite. A conexão inicial e a autorização dispõem de até 25 segundos cada. Depois do retorno autorizado, o painel dispõe de até 45 segundos para sinalizar que está pronto. Apenas a janela e a origem registradas podem confirmar a abertura. Uma recusa explícita encerra a tentativa de imediato. O [teste do painel](../tests/hub-panel-entry.test.cjs) cobre demora, ausência de resposta, origem incorreta, sessão encerrada e sucesso.

A entrada do AVERA, NEZVA, LYVRA e STERYA usa `/espaco/?app=` com a chave do aplicativo. Se o Hub pedir a identificação, o nome do aplicativo aparece antes do login. Quem ainda não tiver uma conta pode abrir o formulário de solicitação. Se a conta já existir e não tiver o vínculo, **Solicitar acesso** abre a opção de alterar o perfil ou a unidade. A pessoa deve informar no chamado qual aplicativo e quais unidades precisa acessar. Só o envio explícito registra um pedido. Valem as aprovações e permissões da Central.

## Avisos de divergência nos aplicativos

Ao mostrar **Com divergência**, explique o motivo registrado no próprio item. A explicação deve estar disponível ao passar o mouse, ao focar com o teclado e ao tocar na tela. Não exiba informações privadas na justificativa. Quando a origem não fornecer detalhes, indique o que a equipe precisa conferir.

## Instalação no projeto da Central

1. Instale as migrações de `supabase/migrations` em ordem no banco que já hospeda a Central. A primeira migração utiliza `public.central_suporte_role(uuid)`. A segunda utiliza as funções de chamado, decisão e auditoria da Central. A terceira instala a reserva de identidades nativas e verifica os vínculos anteriores entre sistemas que compartilham usuários. O schema `hub_private` deve ficar fora da lista de schemas expostos pela Data API.
2. No projeto Vercel `cc-one-hub`, configure `SUPABASE_URL` com a URL do Supabase da Central (`https://lfufcgsfblslppduiwed.supabase.co`) e grave uma chave de servidor dedicada em `SUPABASE_SECRET_KEY`, como variável sensível. Para homologar, limite ambas as variáveis ao ambiente Preview da branch `work/ceo-hub-access-20261203`. Na prévia, são aceitos os domínios exatos do deployment e da branch fornecidos pela Vercel. A origem padrão de produção é `https://cc-one-hub.vercel.app`. Para outros ambientes, defina `HUB_SUPABASE_URL` e `HUB_SUPABASE_SERVICE_ROLE_KEY` em conjunto e use `HUB_ORIGIN` para fixar a origem HTTPS. Mantenha as chaves no servidor.
3. Para ambientes com credencial compartilhada, defina `HUB_APPS` como objeto JSON privado. Cada entrada exige `startUrl`, `callbackUrl` e `secret`. Gere 32 bytes aleatórios, codifique em base64url e configure um segredo exclusivo por aplicativo nos dois servidores. A URL inicial e o callback precisam ser HTTPS e ter a mesma origem. O callback recebe `code` e `state`. O Hub de produção também admite os aplicativos Vercel registrados em `lib/hub-app-oidc.js` por meio da identidade OIDC do deployment.
4. Para inicializar o primeiro suporte, um administrador do banco identifica o UUID de um perfil **ativo de suporte na Central** e executa `scripts/bootstrap-support.sql` via psql, passando `support_subject` e `hub_login` como variáveis. Use uma sessão de terminal privada. O script devolve um código pessoal válido por 15 minutos. Se vencer antes da primeira ativação, repita para o mesmo perfil e login. O script recusa nova inicialização depois que o suporte foi ativado.
5. Em homologação, confirme a entrada, os chamados aprovados e o acesso permitido e negado para cada setor/unidade. Para cada aplicativo, valide a entrada por link direto, o callback, os cookies da própria aplicação, o logout e a revogação. Habilite o aplicativo no domínio oficial quando seu backend já fiscalizar a sessão do Hub e suas políticas locais.

O suporte provisiona a conta e emite códigos de ativação e recuperação na Central, por chamado aprovado que identifique o usuário. Os códigos são de uso único, vencem em 15 minutos e são devolvidos uma única vez para entrega privada. A senha é definida pelo próprio usuário. Após uma recuperação, todas as sessões anteriores expiram, incluindo as dos aplicativos ligados ao Hub. A alteração de setor, unidade ou vínculo também encerra as sessões do usuário. O cadastro no setor Suporte não concede administração de acessos. Essa permissão depende da autorização interna de suporte e do perfil ativo vinculado à Central.

Em **Chamado aprovado**, o suporte pode informar o protocolo exibido na Central, como `CC-1234ABCD`, com ou sem hífen. O identificador completo também é aceito. A Central continua verificando o usuário alvo, o tipo de solicitação, as unidades e a aprovação antes de salvar o acesso.

## Primeiro acesso e perfis existentes

Em **Central de Suporte → Empresas**, cadastre a empresa, seus proprietários e as unidades com seus responsáveis. Dados cadastrais e de contato ficam disponíveis somente para o suporte. O link de abertura de chamado da empresa mostra sua identificação e unidades. A Casal Odonto já aparece na seleção padrão com as unidades que usam as integrações existentes.

Em **Central de Suporte → Acessos**, filtre a lista por sistema, empresa ou unidade. **Cadastrar integrante** abre o formulário em uma tela própria. Selecione a empresa, a lotação e os setores da conta do Hub. Para uma colaboradora de CRC que também atua no RH, selecione **CRC / Comercial** como principal e **RH** como adicional. Em **Permissões por aplicativo**, defina as unidades de cada sistema. A mesma conta pode ter acesso a Salto e Sorocaba no RE-HUMAN e apenas a Salto no AVERA. Salve com um chamado aprovado para o login, a empresa e a lotação do integrante.

### Dicas de treinamento do NEZVA

Em **Central de Suporte → Acessos**, abra **Cadastrar integrante** ou **Acessos cadastrados → Gerenciar**. Em **Permissões por aplicativo**, expanda o NEZVA e marque ou desmarque **Dicas de treinamento**. Salve com o chamado aprovado correspondente. A lista mostra **Dicas ativas** no vínculo do NEZVA quando a opção está marcada.

A opção começa desligada e vale para as unidades já liberadas para a pessoa. Ela exibe o guia em Protocolos, Manutenção de protocolo e Ortodontia. As regras de acesso e os procedimentos do Financeiro continuam os mesmos. Como nas demais edições de acesso, o Hub encerra a sessão do integrante e invalida códigos pendentes. Oriente a pessoa a entrar de novo após a edição.

A [migração](../supabase/migrations/20261222184041_hub_nezva_training_tips.sql) guarda a preferência em `hub_private.grants.training_tips`. O campo booleano `trainingTips` pertence ao vínculo do NEZVA, tanto para perfis novos quanto para os vinculados a um cadastro existente. A edição por um formulário antigo que omite a opção conserva a preferência enquanto o vínculo existir. Ao removê-lo, a preferência também é removida. O NEZVA lê o valor na validação de sessão. A mudança pelo suporte dispensa nova publicação.

### Liberação por setor e unidade

Ao escolher o setor principal, os setores adicionais e as unidades de lotação, confira os aplicativos já marcados. A API também completa os vínculos ausentes na criação com o [mesmo mapeamento](../dist/assets/hub-sector-defaults.mjs) e consulta as unidades no diretório autorizado. O banco verifica o chamado aprovado, a empresa, os setores e as permissões antes de salvar.

| Setor | Aplicativo | Permissão inicial |
| --- | --- | --- |
| Administrativo / Clínico | NEZVA | Operação nas unidades conectadas |
| CRC / Comercial | AVERA | Equipe em uma unidade. Se a lotação incluir mais de uma, escolha a unidade do CRC |
| Esterilização / Protético | STERYA | Equipe nas unidades de lotação da clínica |
| Financeiro | LYVRA | Financeiro com Lembretes, Cobranças e Notas fiscais nas unidades escolhidas |
| RH | RE-HUMAN | RH nas unidades escolhidas |
| Mentoria | CEO Club Mentoria | Selecione pelo nome o perfil existente e confira a função na Mentoria |

Nas permissões por aplicativo é possível ajustar a unidade ou selecionar um cadastro já existente. Para RH em duas unidades e CRC em uma, mantenha as duas lotações e marque só a unidade do CRC no AVERA. Se houver cadastro legado compartilhado por NEZVA e AVERA, vincule a mesma identidade em ambos. Direção e Suporte mantêm seleção explícita de permissões.

Para salvar uma exceção, desmarque o aplicativo. A criação envia `skippedApps` e aceita também o campo anterior `skipNezva`. Sem unidade conectada, o Hub avisa que não há integração disponível. Ao adicionar um setor em **Gerenciar conta**, a tela aplica a mesma seleção inicial ao setor novo. Edições comuns, desativações e recuperação de senha preservam as escolhas e revogações anteriores. A primeira abertura cria os perfis novos nos aplicativos. Se o Hub já estava aberto, recarregue a página.

### Outros perfis

O vínculo da pessoa com a Central de Suporte é opcional. Se ela só precisa dos aplicativos do seu setor, deixe **Central de Suporte · opcional** desmarcada. O campo **Chamado aprovado** identifica a autorização do suporte para a operação.

Em um chamado aprovado para a criação ou edição da conta, o suporte pode selecionar o cadastro de um novo perfil no aplicativo. O Hub reserva o UUID desse usuário na mesma transação do vínculo. AVERA e NEZVA compartilham o mesmo UUID. Mentoria e Central também compartilham um UUID. Remover e restabelecer uma permissão conserva essa identidade.

Para um novo perfil, o formulário envia `{app,role,units,provision:{kind:"new"}}`. No LYVRA, o Hub envia `area: "financeiro"` para novos membros. Vínculos com os códigos antigos `invoices`, `collections` e `reminders` continuam funcionando e conservam sua identidade original. No STERYA, informe `tenantId`. O papel `laboratorio` exige ainda `laboratoryId`. No RE-HUMAN, o colaborador recebe exatamente uma unidade. A sessão devolve o UUID reservado e as opções de provisionamento para o servidor do aplicativo, que cria o perfil no primeiro acesso, de forma idempotente e com vínculo ao ID da pessoa no Hub.

Para um cadastro existente, o suporte vincula o perfil atual. O servidor envia `provision: null` com o seu UUID. O mesmo vale quando um aplicativo irmão reutiliza uma identidade legada já vinculada. Os operadores de suporte e aprovação da Central e os perfis de suporte da Mentoria exigem vinculação de um perfil existente. Um perfil novo da Central começa como solicitante. Quando Mentoria e Central são concedidas à mesma pessoa, a resposta de entrada da Central pode indicar o papel da Mentoria a partir do vínculo autorizado.

## Integração do aplicativo

### Reabertura do NEZVA

A área de trabalho pode antecipar a conexão HTTPS ao endereço autorizado do NEZVA. Isso não inicia uma sessão nem consulta fichas. Ao abrir o aplicativo, o Hub continua emitindo um código único e validando o vínculo atual.

No servidor, a [troca de código](../api/hub.js) aceita a referência da sessão anterior do NEZVA. A [função do banco](../supabase/migrations/20261223163000_hub_nezva_resume.sql) confirma se ela pertence ao mesmo login do Hub e ao mesmo perfil do aplicativo. O NEZVA ainda verifica o papel, as unidades e a validade da sessão nativa. Uma entrada em outra conta ou um novo login seguem o fluxo completo. A revogação continua a impedir o acesso.

O [teste de banco e API](../tests/hub-nezva-resume.test.cjs) verifica a primeira abertura, a reabertura, a troca de sessão, a revogação e o consumo do código. Versões anteriores, sem indicação de reaproveitamento, mantêm a entrada completa.

- A entrada do Hub usa `GET /api/hub?action=launch&app=<id>`. O servidor valida a sessão, o setor e a existência do vínculo antes de redirecionar à URL inicial cadastrada.
- O servidor do aplicativo cria um `state` aleatório com ao menos 32 caracteres base64url e um verificador PKCE de 43 a 128 caracteres base64url. Vincula ambos ao navegador iniciador por cookie seguro e encaminha a `/api/hub?action=authorize&app=<id>&state=<state>&challenge=<SHA-256 base64url do verificador>`. O callback é fixado na configuração do Hub.
- O callback verifica e consome o cookie de estado e envia `POST /api/hub?action=exchange` com autenticação `Bearer` do aplicativo e JSON `{app,code,verifier}`. O Hub retorna `{token,expiresAt,user,grant}`. O código de entrada vence em 60 segundos.
- O aplicativo mantém o token opaco no lado servidor ou em cookie protegido. Para cada operação protegida, envia `POST /api/hub?action=introspect` com a credencial de servidor do aplicativo e JSON `{app,token}`. O resultado traz o vínculo do aplicativo e o perfil central. Em caso de falha, expiração ou revogação, bloqueie a operação. Para autorização, confira o UUID, as permissões locais e a interseção das unidades.
- Na Central, os operadores globais com papel `support` ou `approver` têm as quatro unidades explícitas `salto`, `sorocaba`, `mentoria` e `outra`. O papel `requester` permite acompanhar os próprios chamados. A Mentoria requer a unidade `mentoria`.
- As chaves aceitas são `avera`, `nezva`, `lyvra`, `sterya`, `re-human`, `mentoria` e `central`. A Central pode ter um vínculo próprio mesmo para quem não utiliza a Mentoria.

Em produção, um aplicativo Vercel registrado pode usar o token OIDC da própria requisição como credencial `Bearer` do servidor. O Hub valida o time e o projeto, o ambiente de produção, a assinatura e a validade do token. AVERA e NEZVA usam o mesmo projeto Vercel e cada um exige seu próprio vínculo no Hub. O token autentica somente o aplicativo nas operações `exchange` e `introspect`. O usuário ainda precisa da sessão do Hub e de um vínculo ativo para obter um código de entrada.

Para homologar um aplicativo Vercel registrado, publique seus endpoints e use a URL inicial registrada com uma conta do Hub que tenha o vínculo correspondente. Confirme o callback, a sessão nativa, as unidades permitidas e a revogação. Após homologar, inclua o identificador do aplicativo em `enabledLaunchApps`, em `lib/hub-app-oidc.js`, para liberar sua abertura pela área de trabalho. Uma entrada válida em `HUB_APPS` continua liberando a abertura e aceita OIDC em produção quando suas URLs correspondem às registradas.

Para abrir o painel dentro da área de trabalho, o aplicativo precisa aceitar `embed=1` na entrada e no callback, autorizar o enquadramento apenas pelo Hub oficial e usar cookies de sessão particionados. A entrada envia `ceo-club-hub:authorize` para a origem exata do Hub com o `challenge` PKCE e o `state`. O Hub confere a origem e a janela do painel, autoriza a partir da própria sessão e devolve o callback registrado com um código de uso único. O aplicativo valida seu `state` e troca o código no servidor pelo fluxo de SSO existente.

Ative `embeddedLaunchApps` para o aplicativo de produção após verificar a entrada, a navegação e a sessão no painel. Em `HUB_APPS`, a opção `embedded: true` habilita esse fluxo para um ambiente configurado. O painel mantém os atalhos do Hub e usa a cor do aplicativo selecionado.

Execute `npm ci && npm test` para testar o endpoint e a migração com uma instância PostgreSQL em memória. Os testes usam uma aprovação de chamado simulada e exercitam as transações reais de senha, vínculo e sessão.

Para vincular um perfil existente, selecione a empresa, a lotação e o setor e use **Buscar perfil pelo primeiro nome**. A busca percorre as unidades conectadas da empresa. Confira o nome completo, o aplicativo, o papel e as unidades antes de vincular. O Hub guarda o identificador do cadastro existente para reaproveitar suas permissões e histórico. Use **Novo perfil neste aplicativo** quando a pessoa ainda não tiver cadastro no sistema.

Os scripts em `supabase/legacy-directory` instalam somente a consulta de perfis nos bancos próprios do AVERA/NEZVA, LYVRA, STERYA e RE-HUMAN. Registre um token independente por aplicativo, guarde o SHA-256 do token no banco de origem e o token correspondente no Vault da Central. A conexão no Hub referencia o segredo e a chave publicável do projeto de origem. A consulta exige uma sessão ativa do suporte do Hub e retorna somente nome, identificador, papel e unidades. A Central e a Mentoria pesquisam diretamente no banco da Central. O status do diretório independe da configuração que libera o login único em cada sistema.

Em **Acessos → STERYA → Novo perfil neste aplicativo**, selecione a clínica e, para o perfil de laboratório, escolha um laboratório ativo. O Hub preenche a lotação da equipe. Perfis legados, gestores, suporte e laboratório exigem o escopo completo da clínica. O diretório omite contas que o Hub já provisionou. Reaplique `supabase/legacy-directory/sterya.sql` no projeto do STERYA para instalar o catálogo, que usa a conexão de leitura já configurada. O catálogo está limitado à Casal Odonto e às suas unidades de Salto e Sorocaba. Se o catálogo estiver indisponível ou um vínculo salvo usar identificadores fora do catálogo, o formulário oferece os campos de identificadores usados no provisionamento. Os testes com PostgreSQL local verificam a credencial, o isolamento de clínica e a exclusão de laboratórios inativos.

O chamado aprovado cobre o login, a empresa e a lotação. As permissões por aplicativo podem incluir outras unidades conectadas da mesma empresa, conforme as regras do perfil. Na lista de acessos, o filtro de unidade usa a lotação em **CEO Club Hub** e **Todos os sistemas**, e as permissões quando um aplicativo é selecionado. Papéis globais de suporte e aprovação mantêm exigência de chamado para todas as unidades. No STERYA, os papéis com alcance de clínica exigem as unidades do perfil local.

## Fila de chamados

A página `/suporte/` do CEO Club Hub contém Chamados, Aprovações e Abrir chamado. `npm run build` gera os recursos da tela em `dist/assets`. O navegador usa `/api/central-support` na mesma origem do Hub para consultar chamados, registrar decisões, enviar mensagens e abrir comprovantes. A função valida a sessão do Hub e usa a credencial interna da fila para chamar a API de chamados existente. O backend revalida o papel e o escopo do chamado em cada requisição. Os atalhos de acesso e integração ficam no menu lateral do Hub.

Pedidos de acesso abrem para o CEO Club Hub. A solicitação registra a empresa e a unidade selecionada, ou todas as unidades da empresa. As permissões de cada aplicativo são definidas no cadastro do integrante após a aprovação. O formulário público usa o mesmo banco e as regras existentes de limite de envios e idempotência. Para acionar imediatamente o processador de avisos de WhatsApp após um envio público do Hub, configure `CENTRAL_SUPPORT_WHATSAPP_CRON_SECRET` no Hub com o segredo dedicado da rota de processamento. A criação do chamado registra o aviso na fila existente.

Na seção **Próxima ação** do chamado, suporte pode aprovar, negar ou encaminhar um pedido recebido ou em triagem. Se o suporte encaminhar o pedido, a decisão fica com a aprovadora designada. O histórico registra a decisão e a etapa de execução continua separada.

Em **Integrações**, selecione o sistema para abrir os controles na própria Central de Suporte. O navegador chama `/api/integrations` na origem do Hub. O servidor revalida a sessão e deriva o operador e suas unidades do perfil ativo de suporte da Central. A conexão independe do login único e dos papéis locais do aplicativo. As operações legadas do AVERA que gravam um autor local também validam o vínculo de suporte do AVERA.

A migração `20261204181616_hub_integration_connections.sql` cria o cadastro privado de conectores. Para cada conector, cadastre a URL HTTPS e uma referência a um segredo dedicado no Vault, em `hub_private.integration_connections`. O serviço de destino deve verificar o token correspondente e limitar as ações e unidades aceitas. Para instalação fora do projeto da Central, é possível usar `HUB_INTEGRATIONS` no ambiente exclusivo do servidor no formato `{"avera":{"url":"https://example.com/conector","secret":"<segredo-dedicado>"}}`. O NEZVA pode compartilhar o conector do AVERA.

Valide o status, os históricos e as ações de cada unidade na Central antes de redirecionar uma rota legada. A autorização do WhatsApp Business do LYVRA também requer que a origem do Hub esteja autorizada no aplicativo Meta. Os testes do Hub verificam sessão, papel, escopo, destino externo fixo e ocultação de falhas internas.

Em **Operações → CEO Club Mentoria**, consulte o histórico técnico e o diagnóstico financeiro. O painel de cobranças reutiliza os registros e a auditoria da Mentoria. Para salvar um ajuste, a conta de suporte precisa também da permissão individual de ajuste financeiro no perfil da Mentoria. O motivo e a autoria são registrados pelo fluxo existente. O Hub recusa uma alteração quando a cobrança mudou desde que o formulário foi aberto. A migração `20261204182216_hub_mentoria_support.sql` deve estar instalada no banco da Central antes de habilitar a página. O teste isolado verifica a recusa sem permissão, a autoria do ajuste e o conflito de edição.

Em **Operações → CEO Club Mentoria → Biblioteca**, mantenha pastas, arquivos, links, audiências e materiais vinculados a aulas. O Hub abre uma autorização de uso único para o método e recurso de cada solicitação. Apenas as rotas da Biblioteca na Mentoria aceitam essa autorização. A Mentoria continua validando os destinos, o Storage e a autoria do registro de auditoria. Instale a migração `hub_biblioteca_requests` no banco da Central e publique as rotas da Mentoria antes da validação no Hub. O upload via função segue o limite de payload da hospedagem.

## Métricas da equipe

Abra **Métricas** pelo cartão do Hub ou pela barra lateral em `/espaco/?app=metricas`. A CEO que já usa a Central pela Mentoria pode entrar diretamente em `/suporte/?aba=metricas` com sua identidade verificada. Se houver duas sessões, a do Hub tem prioridade. A sessão da Central não amplia o alcance de uma conta comum do Hub.

### Visão individual

Em **Minhas métricas**, cada colaboradora acompanha as ações da própria conta nos sistemas e nas unidades aos quais está vinculada. O painel mostra ações registradas, sistemas com ações, dias ativos e média por dia ativo. O gráfico por tipo de ação e as abas **Sistemas**, **Distribuição** e **Registro de ações** usam o mesmo recorte. Selecione o período, o sistema, a unidade ou a atividade. A aba **Equipe**, as comparações entre pessoas e o filtro de colaboradora ficam disponíveis apenas para os perfis com visão de equipe.

A [migração de acesso individual](../supabase/migrations/20261229132000_hub_personal_metrics.sql) usa a identidade da sessão do Hub. A função de banco de dados verifica os vínculos ativos e restringe a consulta individual à própria conta antes de selecionar conectores e eventos. A API confirma a correspondência de cada vínculo com a conta. A consulta aceita somente o mês e recusa filtros de conta ou função enviados pelo navegador. Consultar os meses consecutivos exige a mesma autorização em cada mês. O painel se oculta quando a aba fica em segundo plano e confirma a identidade antes de reaparecer. Uma sessão expirada do Hub exige novo acesso, mesmo se houver outra sessão aberta na Central.

### Visão de equipe

As contas habilitadas aparecem de acordo com os vínculos atuais, mesmo sem atividade registrada. O período padrão vai do primeiro dia do mês até hoje, no horário de São Paulo. **Hoje**, **Semana** (desde segunda-feira), **Mês** e **Personalizado** permitem consultar até 367 dias. Selecione **Aplicar** depois de preencher as datas personalizadas. Ao voltar à tela depois de cinco segundos ou mais, o painel consulta os registros novamente. Períodos em andamento são atualizados a cada minuto enquanto a tela está visível. **Atualizar** força uma consulta imediata.

- Escolha sistema, unidade, colaboradora e tipo de ação. Em **Mais filtros**, selecione a área de atividade. Conforme os registros disponíveis, também é possível escolher o passo do AVERA, procedimento do NEZVA, resultado ou canal. Os filtros valem para totais, gráficos e registros.
- O gráfico de evolução inclui dias sem ações. Clique em um dia ou use as setas e Enter para consultar seus registros. Em **Ver valores por dia** também há uma lista. Clique em uma barra da equipe para consultar as ações daquela pessoa. Ao filtrar uma colaboradora, o segundo gráfico mostra a distribuição por atividade.
- A aba **Equipe** exibe volume, dias com registro, média por dia ativo, ação mais frequente e última ação. **Sistemas** mostra totais, pessoas com registros, horário da última ação e contagem por área. Selecione uma área com atividade para ver os registros no sistema correspondente. **Distribuição** compara sistemas, áreas, tipos, unidades, passos, procedimentos, resultados e canais. **Registro de ações** agrupa por dia local, autora, sistema, unidade, tipo e classificação, com o horário da ocorrência mais recente.
- Os destaques são subconjuntos do total. Um resultado de contato também pertence ao grupo de contatos. Marcar a etapa **Em contato** é uma mudança de etapa. O resultado e o canal dependem de um contato salvo. A tentativa conjunta por ligação e WhatsApp no AVERA conta uma vez. O canal do LYVRA só aparece quando a origem fornece a identificação explícita.
- No NEZVA, marcar manualmente um planejamento, salvar um documento, finalizar o tratamento e reabrir o tratamento são ações distintas. A migração de 28/12 recupera marcações manuais ainda presentes e com autoria. Alterações anteriores sem histórico ficam de fora. O histórico de novas marcações e desmarcações, versões de ficha e anamnese e atualizações de documentos guarda somente unidade, autora, data e tipo.

- A liderança do AVERA vê apenas o CRC nas unidades do vínculo de liderança.
- A gestão do LYVRA ou do STERYA vê os sistemas das unidades de gestão. O acesso financeiro à Mentoria exige também o vínculo correspondente.
- O perfil administrativo do NEZVA não libera a gestão por si só. A função temporária exige uma linha privada em `hub_private.metric_interim_managers`, com conta, perfil nativo e validade exclusiva. O banco valida o prazo em toda consulta. A tela descarta o painel após o vencimento. Ao abrir de novo, uma conta com vínculo clínico ativo volta à visão individual se não tiver outra autorização de equipe.
- A identidade da CEO fica vinculada à única aprovadora verificada na instalação e precisa continuar ativa na Central. A conta de suporte verificada pelo Hub tem leitura completa e fica fora da produção da equipe.
- Os testes dos cinco aplicativos operacionais usam o botão **Modo beta** dentro de cada painel. O Hub fornece a identidade do suporte, e cada sistema a valida. A Mentoria mantém o fluxo anterior.

A função `hub_metrics_context` é exclusiva do serviço de backend. O gateway OIDC deve incluir a assinatura de três parâmetros. Cada base operacional exige `hub_team_metrics` com a credencial do diretório correspondente. Cada chamada da API recebe apenas o mês, consulta os aplicativos em paralelo e confirma o par de pessoa e unidade de cada registro antes da resposta. O navegador combina meses somente quando a autorização e os vínculos coincidem. Se uma fonte falhar em algum mês, ela fica fora do período completo, com aviso de dados parciais e traço nos valores sem cobertura. O período segue o fuso de São Paulo, do início do mês até o início do seguinte, sem incluir esse limite. A resposta não inclui nomes de pacientes, documentos, cobranças individuais, conteúdo de mensagens ou credenciais.

Use os históricos disponíveis de contatos, negociações, acompanhamentos, planejamentos, financeiro, peças e estoque. As ações do RE-HUMAN e as conclusões manuais de tarefas do LYVRA passam a ser registradas a partir da respectiva migração. Na Mentoria entram as alterações financeiras de gestão com autoria e o histórico de agenda, biblioteca, conteúdo, atividades e simulados de perfis da equipe. A função de mentor ou financeiro precisa estar vinculada ao HUB. Os dados dos mentorados ficam fora do relatório. A Central conta eventos de chamados com vínculo de autora e unidade. Dias com registro não equivalem a frequência de trabalho. Não há fechamento mensal neste módulo.

Aplique a migração de acesso individual após a de auditoria e antes de atualizar o Hub. Para validar, rode `npm run build` e `node --test --test-concurrency=2 tests/*.test.cjs`. Os testes simulam contas com o mesmo nome, múltiplos vínculos, concessão temporária, revogação, duas unidades e serviço indisponível. O [teste de navegador](../tests/hub-metrics.browser.cjs) usa perfis fictícios em tela de computador e celular. Rode `node tests/hub-metrics.browser.cjs` com Playwright e Chromium disponíveis. Para instalações externas, configure `PLAYWRIGHT_PATH` e `CHROMIUM_PATH`.


### Cobertura das áreas em 28/12/2026

| Sistema | Exemplos de atividade | Critério de contagem |
| --- | --- | --- |
| AVERA | Follow-up por passo, campanhas, funil, plantão, marketing, metas e entradas | A tentativa salva e a conclusão de etapa são eventos diferentes. O efeito automático da conclusão fica de fora. |
| NEZVA | Procedimentos, fichas, planejamento, tratamento, metas | A etapa e o resultado de um contato continuam distintos. Um comando compartilhado só é atribuído ao sistema identificado. |
| LYVRA | Cobrança, negociação, cartas, lembretes, checkouts, notas, diárias, fechamento e contas a pagar | Entram operações atribuíveis. Promessa e negociação entram no destaque de contatos. O envio manual identificado é separado da rotina automática e de testes. |
| STERYA | Catálogo, pedidos, estoque, laboratório, peças, compras e entregas | Recebimento parcial e final são separados quando identificáveis. A entrada automática do pedido em estoque não conta novamente. Edição de catálogo sem unidade comprovada fica fora. |
| RE-HUMAN | Escalas, solicitações, férias, documentos, ponto, comissões, admissão e recrutamento | Uma operação por tipo, transação e unidade durante sessão autorizada. A aprovação substitui a edição genérica da mesma decisão. |
| Mentoria | Agenda, biblioteca, conteúdo, acompanhamento, simulados e cobranças | As criações anteriores dependem de autoria comprovada. Para novos registros, ações em lote de mesmo tipo e transação contam uma vez. Atividades de alunos e testes de suporte ficam de fora. |

O número em cada área depende dos filtros. Zero significa que não há eventos atribuíveis no recorte e um traço indica consulta incompleta. Não é possível deduzir trabalho externo, autoria de cargas automáticas ou versões que já haviam sido sobrescritas. Consultar um formulário ou abrir uma conversa não confirma uma ação. Uma linha do relatório pode reunir várias ocorrências, com a quantidade e o horário da última.

Ao atualizar a integração, publique o HUB compatível com os campos opcionais `area`, `step`, `outcome` e `channel` antes das novas consultas das bases. O catálogo de áreas é validado por sistema. Verifique os testes do HUB com `npm test` e `npm run build` e os testes PostgreSQL de cada aplicativo. A consulta mensal só disponibiliza áreas dos sistemas já autorizados.

## Auditoria de acessos

Abra **Central de Suporte → Auditoria de acessos**. A leitura e a revisão de alertas exigem sessão válida do Hub, perfil de suporte confirmado também pela Central e vínculo com a empresa dos registros. O contador do menu indica alertas pendentes. Em **Ver acessos**, confira as duas contas, os horários e os sistemas vinculados ao navegador. **Marcar como revisado** grava a hora e a conta do revisor sem interromper a sessão da equipe.

O registro começa no login bem-sucedido ou na primeira verificação de uma sessão anterior à implantação. A área mostra o IP inicial informado pela plataforma de hospedagem, navegador e sistema operacional aproximados, horários de São Paulo e o estado da sessão. Os sistemas aparecem depois da troca de credenciais confirmada pelo Hub, verificações válidas da sessão do aplicativo, carregamento autenticado da Central ou consulta autorizada do relatório do Métricas. A atualização por sistema limita gravações repetidas a uma por 30 segundos. O último registro pode refletir uma atualização automática. Uma sessão ativa pode estar ociosa. O histórico não mede produtividade.

Um cookie aleatório de 30 dias, separado da sessão, sobrevive à saída. Apenas o resumo do identificador entra no banco e a tela exibe um código abreviado. Cada nova sessão de outra conta da mesma empresa no mesmo perfil de navegador gera um alerta, mesmo que o IP tenha mudado. Computadores compartilhados podem gerar alertas legítimos. O uso de outro perfil, outra origem, janela privada ou a limpeza dos cookies pode impedir a associação. O alerta por si só não permite identificar a pessoa que estava no computador.

O banco restringe a consulta aos últimos 30 dias, com até 500 sessões e 500 alertas, priorizando pendências. A limpeza dos registros vencidos ocorre ao registrar uma nova sessão. O painel atualiza em primeiro plano a cada minuto. Para implantar, aplique as migrações de auditoria e de registro do Métricas, atualize a lista de funções permitidas em ceo-hub-rpc e então publique o Hub.
