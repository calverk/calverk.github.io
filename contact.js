for(const [id,target] of [['copy','email'],['copyTemplate','template'],['copyPilot','pilotTemplate']]){
 document.getElementById(id).onclick=async()=>{
  const feedback=document.getElementById(id).nextElementSibling,node=document.getElementById(target);
  try{
   await navigator.clipboard.writeText(node.textContent);
   feedback.textContent=target==='email'?'Email copied':'Template copied';
  }catch{
   getSelection().selectAllChildren(node);
   feedback.textContent='Text selected. Copy manually.';
  }
 };
}
